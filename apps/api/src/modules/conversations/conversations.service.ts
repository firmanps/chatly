import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';

const publicUserSelect = {
  id: true,
  name: true,
  avatar: true,
} satisfies Prisma.UserSelect;

const conversationSelect = () =>
  ({
    id: true,
    type: true,
    name: true,
    lastSequence: true,
    lastMessageAt: true,
    createdAt: true,
    members: {
      where: { leftAt: null },
      select: {
        user: { select: publicUserSelect },
        lastReadSequence: true,
        joinedAfterSequence: true,
        role: true,
      },
    },
    messages: {
      take: 1,
      orderBy: { sequence: 'desc' },
      select: {
        id: true,
        senderId: true,
        sequence: true,
        type: true,
        content: true,
        createdAt: true,
        editedAt: true,
        deletedAt: true,
      },
    },
  }) satisfies Prisma.ConversationSelect;

type ConversationRow = Prisma.ConversationGetPayload<{
  select: ReturnType<typeof conversationSelect>;
}>;

interface ConversationListCursor {
  lastMessageAt: string | null;
  createdAt: string;
  id: string;
}

interface PublicParticipant {
  id: string;
  name: string;
  avatar: string | null;
  role?: 'OWNER' | 'ADMIN' | 'MEMBER';
}

export interface ConversationView {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  participants: PublicParticipant[];
  myRole?: 'OWNER' | 'ADMIN' | 'MEMBER';
  joinedAfterSequence?: string;
  lastSequence: string;
  readPointers: { userId: string; sequence: string }[];
  unreadCount: number;
  lastMessageAt: Date | null;
  createdAt: Date;
  lastMessage: {
    id: string;
    senderId: string;
    sequence: string;
    type: 'TEXT' | 'IMAGE';
    content: string | null;
    createdAt: Date;
    editedAt: Date | null;
    deletedAt: Date | null;
  } | null;
}

export interface ConversationListResult {
  items: ConversationView[];
  nextCursor: string | null;
  hasMore: boolean;
}

@Injectable()
export class ConversationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rateLimit: ConversationsRateLimitService,
  ) {}

  async createDirectConversation(
    userId: string,
    recipientId: string,
    ip: string | undefined,
  ): Promise<{ id: string; type: 'DIRECT'; created: boolean }> {
    if (userId.toLowerCase() === recipientId.toLowerCase()) {
      throw new BadRequestException(
        'Cannot create a conversation with yourself',
      );
    }

    await this.rateLimit.checkCreateDirect(userId, ip);

    const recipient = await this.prisma.user.findFirst({
      where: { id: recipientId, emailVerifiedAt: { not: null } },
      select: { id: true },
    });
    if (!recipient) throw new NotFoundException('User not found');

    const participants = [
      userId.toLowerCase(),
      recipient.id.toLowerCase(),
    ].sort();
    const directKey = participants.join(':');
    const existing = await this.findExistingDirect(directKey, participants);
    if (existing) return existing;

    try {
      return await this.prisma.$transaction(async (transaction) => {
        const conversation = await transaction.conversation.create({
          data: { type: 'DIRECT', directKey },
          select: { id: true, type: true },
        });
        await transaction.conversationMember.createMany({
          data: participants.map((participantId) => ({
            conversationId: conversation.id,
            userId: participantId,
          })),
        });
        return { id: conversation.id, type: 'DIRECT', created: true as const };
      });
    } catch (error: unknown) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const concurrent = await this.findExistingDirect(
          directKey,
          participants,
        );
        if (concurrent) return concurrent;
      }
      throw error;
    }
  }

  async listConversations(
    userId: string,
    limit: number,
    cursor: string | undefined,
  ): Promise<ConversationListResult> {
    const position = cursor ? this.decodeCursor(cursor) : undefined;
    return this.prisma.$transaction(
      async (transaction) => {
        const page = await transaction.$queryRaw<
          { id: string; createdAt: Date; lastMessageAt: Date | null }[]
        >`
          WITH visible AS (
            SELECT c.id, c.created_at, CASE
              WHEN c.last_sequence > cm.joined_after_sequence THEN c.last_message_at
            END AS activity
            FROM conversation_members cm
            JOIN conversations c ON c.id = cm.conversation_id
            WHERE cm.user_id = ${userId}::uuid AND cm.left_at IS NULL
          )
          SELECT id, created_at AS "createdAt", activity AS "lastMessageAt"
          FROM visible
          ${position ? this.cursorFilter(position) : Prisma.empty}
          ORDER BY activity DESC NULLS LAST, created_at DESC, id DESC
          LIMIT ${limit + 1}
        `;
        const hasMore = page.length > limit;
        const items = page.slice(0, limit);
        const lastItem = items.at(-1);
        const ids = items.map(({ id }) => id);
        if (!ids.length) return { items: [], hasMore: false, nextCursor: null };
        const rows = await transaction.conversation.findMany({
          where: { id: { in: ids } },
          select: conversationSelect(),
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        const unread = await this.getUnreadCounts(transaction, userId, ids);
        return {
          items: ids.flatMap((id) => {
            const conversation = byId.get(id);
            return conversation
              ? [
                  this.toConversationView(
                    conversation,
                    userId,
                    unread.get(id) ?? 0,
                  ),
                ]
              : [];
          }),
          hasMore,
          nextCursor:
            hasMore && lastItem
              ? this.encodeCursor({
                  lastMessageAt: lastItem.lastMessageAt?.toISOString() ?? null,
                  createdAt: lastItem.createdAt.toISOString(),
                  id: lastItem.id,
                })
              : null,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async getConversation(
    userId: string,
    conversationId: string,
  ): Promise<ConversationView> {
    return this.prisma.$transaction(
      async (transaction) => {
        const conversation = await transaction.conversation.findFirst({
          where: {
            id: conversationId,
            members: { some: { userId, leftAt: null } },
          },
          select: conversationSelect(),
        });
        if (!conversation)
          throw new NotFoundException('Conversation not found');
        const unread = await this.getUnreadCounts(transaction, userId, [
          conversation.id,
        ]);
        return this.toConversationView(
          conversation,
          userId,
          unread.get(conversation.id) ?? 0,
        );
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  private async findExistingDirect(
    directKey: string,
    expectedParticipants: string[],
  ): Promise<{ id: string; type: 'DIRECT'; created: false } | null> {
    const conversation = await this.prisma.conversation.findUnique({
      where: { directKey },
      select: {
        id: true,
        type: true,
        members: { select: { userId: true } },
      },
    });
    if (!conversation) return null;

    const actualParticipants = conversation.members
      .map(({ userId }) => userId.toLowerCase())
      .sort();
    if (
      conversation.type !== 'DIRECT' ||
      actualParticipants.length !== 2 ||
      actualParticipants.some(
        (participantId, index) => participantId !== expectedParticipants[index],
      )
    ) {
      throw new ConflictException('Conversation data is inconsistent');
    }

    return { id: conversation.id, type: 'DIRECT', created: false };
  }

  private async getUnreadCounts(
    transaction: Prisma.TransactionClient,
    userId: string,
    conversationIds: string[],
  ) {
    if (!conversationIds.length) return new Map<string, number>();
    const rows = await transaction.$queryRaw<
      { conversationId: string; count: bigint }[]
    >`
      SELECT m.conversation_id AS "conversationId", count(*) AS count
      FROM conversation_members cm
      JOIN messages m ON m.conversation_id = cm.conversation_id
        AND m.sequence > cm.last_read_sequence
      WHERE cm.user_id = ${userId}::uuid
        AND cm.left_at IS NULL
        AND cm.conversation_id IN (${Prisma.join(conversationIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND m.sender_id <> cm.user_id
        AND m.deleted_at IS NULL
      GROUP BY m.conversation_id
    `;
    return new Map(
      rows.map(({ conversationId, count }) => [conversationId, Number(count)]),
    );
  }

  private toConversationView(
    conversation: ConversationRow,
    userId: string,
    unreadCount: number,
  ): ConversationView {
    const group = conversation.type === 'GROUP';
    const ownMember = conversation.members.find(
      ({ user }) => user.id === userId,
    );
    const floor = ownMember?.joinedAfterSequence ?? 0n;
    const latest = conversation.messages[0];
    const lastMessage = latest && latest.sequence > floor ? latest : undefined;
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      participants: conversation.members
        .filter(({ user }) => user.id !== userId)
        .map(({ user, role }) => (group ? { ...user, role } : user)),
      ...(group && {
        myRole: ownMember?.role,
        joinedAfterSequence: floor.toString(),
      }),
      readPointers: conversation.members
        .filter(
          (member) =>
            !group ||
            (member.lastReadSequence > floor &&
              member.lastReadSequence > member.joinedAfterSequence),
        )
        .map(({ user, lastReadSequence }) => ({
          userId: user.id,
          sequence: lastReadSequence.toString(),
        })),
      unreadCount,
      lastSequence: conversation.lastSequence.toString(),
      lastMessageAt: group
        ? (lastMessage?.createdAt ?? null)
        : conversation.lastMessageAt,
      createdAt: conversation.createdAt,
      lastMessage: lastMessage
        ? {
            ...lastMessage,
            sequence: lastMessage.sequence.toString(),
          }
        : null,
    };
  }

  private cursorFilter(cursor: ConversationListCursor): Prisma.Sql {
    const tie = Prisma.sql`(created_at, id) < (${new Date(cursor.createdAt)}, ${cursor.id}::uuid)`;
    if (cursor.lastMessageAt === null) {
      return Prisma.sql`WHERE activity IS NULL AND ${tie}`;
    }

    const lastMessageAt = new Date(cursor.lastMessageAt);
    return Prisma.sql`
      WHERE activity IS NULL OR activity < ${lastMessageAt}
        OR (activity = ${lastMessageAt} AND ${tie})
    `;
  }

  private encodeCursor(cursor: ConversationListCursor): string {
    return Buffer.from(JSON.stringify(cursor)).toString('base64url');
  }

  private decodeCursor(cursor: string): ConversationListCursor {
    try {
      const parsed: unknown = JSON.parse(
        Buffer.from(cursor, 'base64url').toString('utf8'),
      );
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        !('lastMessageAt' in parsed) ||
        (parsed.lastMessageAt !== null &&
          (typeof parsed.lastMessageAt !== 'string' ||
            Number.isNaN(Date.parse(parsed.lastMessageAt)))) ||
        !('createdAt' in parsed) ||
        typeof parsed.createdAt !== 'string' ||
        Number.isNaN(Date.parse(parsed.createdAt)) ||
        !('id' in parsed) ||
        typeof parsed.id !== 'string' ||
        !isUUID(parsed.id)
      ) {
        throw new BadRequestException('Invalid conversation cursor');
      }
      return {
        lastMessageAt: parsed.lastMessageAt,
        createdAt: parsed.createdAt,
        id: parsed.id,
      };
    } catch (error: unknown) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException('Invalid conversation cursor');
    }
  }
}
