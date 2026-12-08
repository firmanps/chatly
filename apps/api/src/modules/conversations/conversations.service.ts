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
      select: { user: { select: publicUserSelect }, lastReadSequence: true },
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
}

export interface ConversationView {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  participants: PublicParticipant[];
  lastSequence: string;
  readPointers: { userId: string; sequence: string }[];
  unreadCount: number;
  lastMessageAt: Date | null;
  createdAt: Date;
  lastMessage: {
    id: string;
    senderId: string;
    sequence: string;
    type: 'TEXT';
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
        const rows = await transaction.conversation.findMany({
          where: {
            members: { some: { userId } },
            ...(position && { OR: this.cursorFilter(position) }),
          },
          orderBy: [
            { lastMessageAt: { sort: 'desc', nulls: 'last' } },
            { createdAt: 'desc' },
            { id: 'desc' },
          ],
          take: limit + 1,
          select: conversationSelect(),
        });

        const hasMore = rows.length > limit;
        const items = hasMore ? rows.slice(0, limit) : rows;
        const lastItem = items.at(-1);
        const unread = await this.getUnreadCounts(
          transaction,
          userId,
          items.map(({ id }) => id),
        );
        return {
          items: items.map((conversation) =>
            this.toConversationView(
              conversation,
              userId,
              unread.get(conversation.id) ?? 0,
            ),
          ),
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
            members: { some: { userId } },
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
    const lastMessage = conversation.messages[0];
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      participants: conversation.members
        .map(({ user }) => user)
        .filter(({ id }) => id !== userId),
      readPointers: conversation.members.map(({ user, lastReadSequence }) => ({
        userId: user.id,
        sequence: lastReadSequence.toString(),
      })),
      unreadCount,
      lastSequence: conversation.lastSequence.toString(),
      lastMessageAt: conversation.lastMessageAt,
      createdAt: conversation.createdAt,
      lastMessage: lastMessage
        ? {
            ...lastMessage,
            sequence: lastMessage.sequence.toString(),
          }
        : null,
    };
  }

  private cursorFilter(
    cursor: ConversationListCursor,
  ): Prisma.ConversationWhereInput[] {
    const createdAt = new Date(cursor.createdAt);
    if (cursor.lastMessageAt === null) {
      return [
        { lastMessageAt: null, createdAt: { lt: createdAt } },
        {
          lastMessageAt: null,
          createdAt,
          id: { lt: cursor.id },
        },
      ];
    }

    const lastMessageAt = new Date(cursor.lastMessageAt);
    return [
      { lastMessageAt: { lt: lastMessageAt } },
      { lastMessageAt, createdAt: { lt: createdAt } },
      { lastMessageAt, createdAt, id: { lt: cursor.id } },
      { lastMessageAt: null },
    ];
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
