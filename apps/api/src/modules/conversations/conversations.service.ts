import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { isUUID } from 'class-validator';
import { Prisma } from '../../generated/prisma/client';
import type { ConversationRole } from '../../generated/prisma/enums';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import type { ConversationStateDto } from './dto/conversation-state.dto';
import type { SharedContentDto } from './dto/shared-content.dto';
import { requireActiveMember } from './conversation-access';

const publicUserSelect = {
  id: true,
  name: true,
  username: true,
  avatar: true,
} satisfies Prisma.UserSelect;

function messageLinks(content: string | null): string[] {
  const links = new Set<string>();
  for (const candidate of content?.match(/https?:\/\/[^\s<>"']+/gi) ?? []) {
    const url = URL.parse(candidate.replace(/[.,!?;:)\]}]+$/, ''));
    if (url && !url.username && !url.password) links.add(url.href);
  }
  return [...links];
}

const unreadMessage = Prisma.sql`
  m.sequence > cm.last_read_sequence
  AND m.sender_id <> cm.user_id
  AND m.deleted_at IS NULL
  AND m.sequence > greatest(cm.joined_after_sequence, cm.cleared_through_sequence)
  AND NOT EXISTS (
    SELECT 1 FROM hidden_messages h WHERE h.user_id = cm.user_id AND h.message_id = m.id
  )
`;

const conversationSelect = (userId: string) =>
  ({
    id: true,
    type: true,
    name: true,
    avatar: true,
    lastSequence: true,
    lastMessageAt: true,
    createdAt: true,
    members: {
      where: { leftAt: null },
      select: {
        user: { select: publicUserSelect },
        lastReadSequence: true,
        joinedAt: true,
        joinedAfterSequence: true,
        clearedThroughSequence: true,
        archived: true,
        role: true,
      },
    },
    messages: {
      where: { hiddenBy: { none: { userId } } },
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
  username?: string;
  avatar: string | null;
  role?: ConversationRole;
}

export interface ConversationView {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  avatar?: string | null;
  participants: PublicParticipant[];
  myRole?: ConversationRole;
  joinedAfterSequence?: string;
  membershipJoinedAt?: Date;
  lastSequence: string;
  readPointers: { userId: string; sequence: string }[];
  unreadCount: number;
  matchedMessage?: string;
  archived: boolean;
  clearedThroughSequence?: string;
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

  async listSharedContent(
    userId: string,
    recipientId: string,
    dto: SharedContentDto,
  ) {
    const peerId = recipientId.toLowerCase();
    const before = dto.before === undefined ? undefined : BigInt(dto.before);
    if (before !== undefined && before > 9223372036854775807n) {
      throw new BadRequestException('Invalid message cursor');
    }
    const directKey = [userId, peerId].sort().join(':');
    const empty = {
      conversationId: null,
      items: [],
      nextCursor: null,
      hasMore: false,
    };
    if (userId === peerId) return empty;

    return this.prisma.$transaction(
      async (transaction) => {
        const conversation = await transaction.conversation.findUnique({
          where: {
            directKey,
            type: 'DIRECT',
            members: { some: { userId: peerId, leftAt: null } },
          },
          select: { id: true },
        });
        if (!conversation) return empty;
        const { visibleAfterSequence } = await requireActiveMember(
          transaction,
          conversation.id,
          userId,
        );
        const limit = Math.min(dto.limit, 30);
        const rows = await transaction.message.findMany({
          where: {
            conversationId: conversation.id,
            sequence: { gt: visibleAfterSequence, lt: before },
            deletedAt: null,
            hiddenBy: { none: { userId } },
            ...(dto.kind === 'photos'
              ? {
                  type: 'IMAGE',
                  attachment: { asset: { state: 'ACTIVE', restricted: true } },
                }
              : {
                  type: 'TEXT',
                  OR: [
                    { content: { contains: 'https://', mode: 'insensitive' } },
                    { content: { contains: 'http://', mode: 'insensitive' } },
                  ],
                }),
          },
          orderBy: { sequence: 'desc' },
          take: limit + 1,
          select: {
            id: true,
            createdAt: true,
            sequence: true,
            content: true,
            attachment: { select: { id: true } },
          },
        });
        const page = rows.slice(0, limit);
        const hasMore = rows.length > limit;
        return {
          conversationId: conversation.id,
          items: page.flatMap<{
            id: string;
            createdAt: Date;
            attachmentId: string | null;
            links: string[];
          }>(({ id, createdAt, attachment, content }) => {
            if (dto.kind === 'photos' && attachment)
              return [
                { id, createdAt, attachmentId: attachment.id, links: [] },
              ];
            const links = messageLinks(content);
            return links.length
              ? [{ id, createdAt, attachmentId: null, links }]
              : [];
          }),
          nextCursor: hasMore
            ? (page.at(-1)?.sequence.toString() ?? null)
            : null,
          hasMore,
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async listConversations(
    userId: string,
    limit: number,
    cursor: string | undefined,
    query?: string,
    archived = false,
  ): Promise<ConversationListResult> {
    const position = cursor ? this.decodeCursor(cursor) : undefined;
    if (query) await this.rateLimit.checkSearch(userId);
    const pattern = query ? `%${query.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    const archiveFilter = archived
      ? Prisma.sql`AND cm.archived = true`
      : pattern
        ? Prisma.empty
        : Prisma.sql`AND cm.archived = false`;
    return this.prisma.$transaction(
      async (transaction) => {
        const page = await transaction.$queryRaw<
          {
            id: string;
            createdAt: Date;
            lastMessageAt: Date | null;
            matchedMessage: string | null;
          }[]
        >`
          WITH visible AS (
            SELECT c.id, c.created_at, latest.created_at AS activity,
              ${pattern ? Prisma.sql`matched.preview` : Prisma.sql`NULL::text`} AS "matchedMessage"
            FROM conversation_members cm
            JOIN conversations c ON c.id = cm.conversation_id
            LEFT JOIN LATERAL (
              SELECT m.created_at FROM messages m
              WHERE m.conversation_id = c.id AND m.sequence > greatest(cm.joined_after_sequence, cm.cleared_through_sequence)
                AND NOT EXISTS (
                  SELECT 1 FROM hidden_messages h WHERE h.user_id = cm.user_id AND h.message_id = m.id
                )
              ORDER BY m.sequence DESC LIMIT 1
            ) latest ON TRUE
            ${
              pattern
                ? Prisma.sql`
              LEFT JOIN LATERAL (
                SELECT CASE WHEN snippet.start_at > 1 THEN '…' ELSE '' END ||
                  substring(m.content FROM snippet.start_at FOR 160) AS preview
                FROM messages m
                CROSS JOIN LATERAL (
                  SELECT greatest(strpos(lower(m.content), lower(${query})) - 35, 1) AS start_at
                ) snippet
                WHERE m.conversation_id = c.id AND m.sequence > greatest(cm.joined_after_sequence, cm.cleared_through_sequence)
                  AND m.type = 'TEXT' AND m.deleted_at IS NULL AND m.content IS NOT NULL
                  AND m.content ILIKE ${pattern}
                  AND NOT EXISTS (
                    SELECT 1 FROM hidden_messages h WHERE h.user_id = cm.user_id AND h.message_id = m.id
                  )
                ORDER BY m.sequence DESC LIMIT 1
              ) matched ON TRUE`
                : Prisma.empty
            }
            WHERE cm.user_id = ${userId}::uuid AND cm.left_at IS NULL
              ${archiveFilter}
              AND (cm.cleared_through_sequence IS NULL OR latest.created_at IS NOT NULL)
            ${
              pattern
                ? Prisma.sql`AND (
              matched.preview IS NOT NULL OR c.name ILIKE ${pattern} OR (
                c.type = 'DIRECT' AND EXISTS (
                  SELECT 1 FROM conversation_members peer JOIN users u ON u.id = peer.user_id
                  WHERE peer.conversation_id = c.id AND peer.left_at IS NULL
                    AND peer.user_id <> cm.user_id AND u.name ILIKE ${pattern}
                )
              )
            )`
                : Prisma.empty
            }
          )
          SELECT id, created_at AS "createdAt", activity AS "lastMessageAt", "matchedMessage"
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
          select: conversationSelect(userId),
        });
        const byId = new Map(rows.map((row) => [row.id, row]));
        const unread = await this.getUnreadCounts(transaction, userId, ids);
        return {
          items: items.flatMap(({ id, matchedMessage }) => {
            const conversation = byId.get(id);
            return conversation
              ? [
                  {
                    ...this.toConversationView(
                      conversation,
                      userId,
                      unread.get(id) ?? 0,
                    ),
                    ...(matchedMessage && { matchedMessage }),
                  },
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

  async updateState(
    userId: string,
    conversationId: string,
    action: ConversationStateDto['action'],
  ) {
    const membership = { conversationId, userId, leftAt: null };
    await this.prisma.$transaction(async (transaction) => {
      if (action === 'delete') {
        await requireActiveMember(transaction, conversationId, userId);
        // Message creation increments this same row before inserting the message.
        const [conversation] = await transaction.$queryRaw<
          { sequence: bigint }[]
        >`
          SELECT last_sequence AS sequence FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE
        `;
        if (!conversation)
          throw new NotFoundException('Conversation not found');
        const updated = await transaction.conversationMember.updateMany({
          where: membership,
          data: {
            archived: false,
            clearedThroughSequence: conversation.sequence,
          },
        });
        if (!updated.count)
          throw new NotFoundException('Conversation not found');
      } else {
        const updated = await transaction.conversationMember.updateMany({
          where: membership,
          data: { archived: action === 'archive' },
        });
        if (!updated.count)
          throw new NotFoundException('Conversation not found');
      }
    });
    return { conversationId, userId };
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
          select: conversationSelect(userId),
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

  async getArchivedUnreadCount(userId: string) {
    const [result] = await this.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT count(*) AS count
      FROM conversation_members cm
      WHERE cm.user_id = ${userId}::uuid AND cm.left_at IS NULL AND cm.archived = true
        AND EXISTS (
          SELECT 1 FROM messages m
          WHERE m.conversation_id = cm.conversation_id AND ${unreadMessage}
        )
    `;
    return { count: Number(result.count) };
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
      WHERE cm.user_id = ${userId}::uuid
        AND cm.left_at IS NULL
        AND cm.conversation_id IN (${Prisma.join(conversationIds.map((id) => Prisma.sql`${id}::uuid`))})
        AND ${unreadMessage}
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
    const cleared = ownMember?.clearedThroughSequence;
    const visibleAfter = cleared != null && cleared > floor ? cleared : floor;
    const latest = conversation.messages[0];
    const lastMessage =
      latest && latest.sequence > visibleAfter ? latest : undefined;
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      participants: conversation.members
        .filter(({ user }) => user.id !== userId)
        .map(({ user: { id, name, avatar, username }, role }) => ({
          id,
          name,
          avatar,
          ...(group && { username, role }),
        })),
      ...(group && {
        avatar: conversation.avatar,
        myRole: ownMember?.role,
        joinedAfterSequence: floor.toString(),
        membershipJoinedAt: ownMember?.joinedAt,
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
      archived: ownMember?.archived ?? false,
      ...(cleared != null && { clearedThroughSequence: cleared.toString() }),
      lastSequence: conversation.lastSequence.toString(),
      lastMessageAt: lastMessage?.createdAt ?? null,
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
