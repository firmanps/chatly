import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { ConversationsService } from './conversations.service';

jest.mock('../../infrastructure/prisma/prisma.service', () => ({
  PrismaService: Symbol('PrismaService'),
}));
jest.mock('./conversations-rate-limit.service', () => ({
  ConversationsRateLimitService: Symbol('ConversationsRateLimitService'),
}));

type UserSummary = { id: string };
type DirectRecord = {
  id: string;
  type: 'DIRECT' | 'GROUP';
  members: Array<{ userId: string }>;
};
type ConversationRecord = {
  id: string;
  type: 'DIRECT' | 'GROUP';
  name: string | null;
  lastSequence: bigint;
  lastMessageAt: Date | null;
  createdAt: Date;
  members: Array<{
    user: { id: string; name: string; avatar: string | null };
    lastReadSequence: bigint;
    archived: boolean;
  }>;
  messages: Array<{
    id: string;
    senderId: string;
    sequence: bigint;
    type: 'TEXT';
    content: string | null;
    createdAt: Date;
  }>;
};

const userId = '00000000-0000-4000-8000-000000000001';
const recipientId = '00000000-0000-4000-8000-000000000002';
const conversationId = '00000000-0000-4000-8000-000000000003';
const createdAt = new Date('2026-12-07T08:00:00.000Z');

describe('ConversationsService', () => {
  let conversations: ConversationsService;
  const transactionClient = {
    conversation: {
      create: jest.fn<
        Promise<{ id: string; type: 'DIRECT' | 'GROUP' }>,
        [Prisma.ConversationCreateArgs]
      >(),
      findMany: jest.fn<
        Promise<ConversationRecord[]>,
        [Prisma.ConversationFindManyArgs]
      >(),
      findFirst: jest.fn<
        Promise<ConversationRecord | null>,
        [Prisma.ConversationFindFirstArgs]
      >(),
    },
    conversationMember: {
      createMany: jest.fn<
        Promise<{ count: number }>,
        [Prisma.ConversationMemberCreateManyArgs]
      >(),
    },
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  const transaction = jest.fn(
    <T>(callback: (client: typeof transactionClient) => Promise<T>) =>
      callback(transactionClient),
  );
  const prisma = {
    user: {
      findFirst: jest.fn<
        Promise<UserSummary | null>,
        [Prisma.UserFindFirstArgs]
      >(),
    },
    conversation: {
      create: transactionClient.conversation.create,
      findUnique: jest.fn<
        Promise<DirectRecord | null>,
        [Prisma.ConversationFindUniqueArgs]
      >(),
      findMany: transactionClient.conversation.findMany,
      findFirst: transactionClient.conversation.findFirst,
    },
    conversationMember: {
      createMany: transactionClient.conversationMember.createMany,
    },
    $transaction: transaction,
  };
  const rateLimit = {
    checkCreateDirect: jest.fn<Promise<void>, [string, string | undefined]>(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        ConversationsService,
        { provide: PrismaService, useValue: prisma },
        { provide: ConversationsRateLimitService, useValue: rateLimit },
      ],
    }).compile();
    conversations = module.get(ConversationsService);
  });

  it('creates a direct conversation and both members in one transaction', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: recipientId });
    prisma.conversation.findUnique.mockResolvedValue(null);
    transactionClient.conversation.create.mockResolvedValue({
      id: conversationId,
      type: 'DIRECT',
    });
    transactionClient.conversationMember.createMany.mockResolvedValue({
      count: 2,
    });

    await expect(
      conversations.createDirectConversation(userId, recipientId, '192.0.2.1'),
    ).resolves.toEqual({ id: conversationId, type: 'DIRECT', created: true });

    expect(rateLimit.checkCreateDirect).toHaveBeenCalledWith(
      userId,
      '192.0.2.1',
    );
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: { id: recipientId, emailVerifiedAt: { not: null } },
      select: { id: true },
    });
    expect(transactionClient.conversation.create).toHaveBeenCalledWith({
      data: {
        type: 'DIRECT',
        directKey: `${userId}:${recipientId}`,
      },
      select: { id: true, type: true },
    });
    expect(
      transactionClient.conversationMember.createMany,
    ).toHaveBeenCalledWith({
      data: [
        { conversationId, userId },
        { conversationId, userId: recipientId },
      ],
    });
  });

  it('returns a valid existing pair without creating duplicate rows', async () => {
    prisma.user.findFirst.mockResolvedValue({ id: recipientId });
    prisma.conversation.findUnique.mockResolvedValue({
      id: conversationId,
      type: 'DIRECT',
      members: [{ userId }, { userId: recipientId }],
    });

    await expect(
      conversations.createDirectConversation(userId, recipientId, undefined),
    ).resolves.toEqual({ id: conversationId, type: 'DIRECT', created: false });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('rejects self-conversations and recipients that are not eligible', async () => {
    await expect(
      conversations.createDirectConversation(userId, userId, undefined),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findFirst).not.toHaveBeenCalled();

    prisma.user.findFirst.mockResolvedValue(null);
    await expect(
      conversations.createDirectConversation(userId, recipientId, undefined),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('lists only the caller conversations with public participants and stable paging', async () => {
    transactionClient.$queryRaw.mockResolvedValueOnce([
      { id: conversationId, createdAt, lastMessageAt: null },
      {
        id: '00000000-0000-4000-8000-000000000004',
        createdAt,
        lastMessageAt: null,
      },
    ]);
    prisma.conversation.findMany.mockResolvedValue([
      {
        id: conversationId,
        type: 'DIRECT',
        name: null,
        lastSequence: 0n,
        lastMessageAt: null,
        createdAt,
        members: [
          {
            archived: false,
            lastReadSequence: 0n,
            user: { id: userId, name: 'Caller', avatar: null },
          },
          {
            archived: true,
            lastReadSequence: 0n,
            user: {
              id: recipientId,
              name: 'Recipient',
              avatar: null,
            },
          },
        ],
        messages: [],
      },
    ]);

    const result = await conversations.listConversations(userId, 1, undefined);

    expect(prisma.conversation.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: { in: [conversationId] } },
      }),
    );
    expect(result.items).toEqual([
      {
        id: conversationId,
        type: 'DIRECT',
        name: null,
        participants: [{ id: recipientId, name: 'Recipient', avatar: null }],
        lastSequence: '0',
        readPointers: [
          { userId, sequence: '0' },
          { userId: recipientId, sequence: '0' },
        ],
        unreadCount: 0,
        archived: false,
        lastMessageAt: null,
        createdAt,
        lastMessage: null,
      },
    ]);
    expect(result.hasMore).toBe(true);
    expect(typeof result.nextCursor).toBe('string');
  });

  it('returns 404 for a conversation where the caller is not a member', async () => {
    prisma.conversation.findFirst.mockResolvedValue(null);

    await expect(
      conversations.getConversation(userId, conversationId),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.conversation.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: conversationId,
          members: { some: { userId, leftAt: null } },
        },
      }),
    );
  });
});
