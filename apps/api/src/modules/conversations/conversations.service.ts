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

const conversationSelect = (userId: string) =>
  ({
    id: true,
    type: true,
    name: true,
    lastSequence: true,
    lastMessageAt: true,
    createdAt: true,
    members: {
      where: { userId: { not: userId } },
      select: { user: { select: publicUserSelect } },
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
  lastMessageAt: Date | null;
  createdAt: Date;
  lastMessage: {
    id: string;
    senderId: string;
    sequence: string;
    type: 'TEXT';
    content: string | null;
    createdAt: Date;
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
    const rows = await this.prisma.conversation.findMany({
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
      select: conversationSelect(userId),
    });

    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const lastItem = items.at(-1);
    return {
      items: items.map((conversation) => this.toConversationView(conversation)),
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
  }

  async getConversation(
    userId: string,
    conversationId: string,
  ): Promise<ConversationView> {
    const conversation = await this.prisma.conversation.findFirst({
      where: {
        id: conversationId,
        members: { some: { userId } },
      },
      select: conversationSelect(userId),
    });
    if (!conversation) throw new NotFoundException('Conversation not found');
    return this.toConversationView(conversation);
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

  private toConversationView(conversation: ConversationRow): ConversationView {
    const lastMessage = conversation.messages[0];
    return {
      id: conversation.id,
      type: conversation.type,
      name: conversation.name,
      participants: conversation.members.map(({ user }) => user),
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
