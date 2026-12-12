import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { MessagesService } from './messages.service';

jest.mock('../../infrastructure/prisma/prisma.service', () => ({
  PrismaService: Symbol('PrismaService'),
}));

type MessageRecord = {
  id: string;
  conversationId: string;
  clientMessageId: string;
  senderId: string;
  sequence: bigint;
  type: 'TEXT';
  content: string | null;
  replyToId: string | null;
  replyTo: null;
  createdAt: Date;
};

type EditableMessageRecord = MessageRecord & {
  editedAt: Date | null;
  deletedAt: Date | null;
  attachment: null;
  originalPayloadHash: string | null;
};

const userId = '00000000-0000-4000-8000-000000000001';
const conversationId = '00000000-0000-4000-8000-000000000002';
const clientMessageId = '00000000-0000-4000-8000-000000000003';
const createdAt = new Date('2026-12-07T08:00:00.000Z');

function message(sequence: bigint): MessageRecord {
  return {
    id: '00000000-0000-4000-8000-000000000004',
    conversationId,
    clientMessageId,
    senderId: userId,
    sequence,
    type: 'TEXT',
    content: 'hello',
    replyToId: null,
    replyTo: null,
    createdAt,
  };
}

function editableMessage(
  createdAt: Date,
  editedAt: Date | null = null,
): EditableMessageRecord {
  return {
    ...message(1n),
    createdAt,
    editedAt,
    deletedAt: null,
    attachment: null,
    originalPayloadHash: null,
  };
}

describe('MessagesService', () => {
  let messages: MessagesService;
  const transactionClient = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    conversationMember: {
      findUnique: jest.fn<
        Promise<{
          id: string;
          joinedAfterSequence: bigint;
          clearedThroughSequence?: bigint;
        } | null>,
        [Prisma.ConversationMemberFindUniqueArgs]
      >(),
    },
    conversation: {
      update: jest.fn<
        Promise<{ id: string; lastSequence: bigint }>,
        [Prisma.ConversationUpdateArgs]
      >(),
    },
    message: {
      findUnique: jest.fn<
        Promise<MessageRecord | null>,
        [Prisma.MessageFindUniqueArgs]
      >(),
      findUniqueOrThrow: jest.fn(),
      create: jest.fn<Promise<MessageRecord>, [Prisma.MessageCreateArgs]>(),
      update: jest.fn(),
      findMany: jest.fn<
        Promise<Array<MessageRecord & { hiddenBy: { userId: string }[] }>>,
        [Prisma.MessageFindManyArgs]
      >(),
    },
  };
  const transaction = jest.fn(
    <T>(callback: (client: typeof transactionClient) => Promise<T>) =>
      callback(transactionClient),
  );
  const prisma = {
    conversationMember: {
      findUnique: transactionClient.conversationMember.findUnique,
    },
    message: {
      findUnique: transactionClient.message.findUnique,
      findMany: transactionClient.message.findMany,
    },
    $transaction: transaction,
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    transaction.mockImplementation((callback) => callback(transactionClient));
    const module = await Test.createTestingModule({
      providers: [
        MessagesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    messages = module.get(MessagesService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('creates a message and advances the conversation counter in one transaction', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.message.findUnique.mockResolvedValue(null);
    transactionClient.conversation.update
      .mockResolvedValueOnce({ id: conversationId, lastSequence: 1n })
      .mockResolvedValueOnce({ id: conversationId, lastSequence: 1n });
    transactionClient.message.create.mockResolvedValue(message(1n));

    await expect(
      messages.sendMessage(conversationId, userId, clientMessageId, 'hello'),
    ).resolves.toEqual({
      message: { ...message(1n), sequence: '1' },
      created: true,
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    const updateCalls = transactionClient.conversation.update.mock.calls;
    expect(updateCalls[0]?.[0].where).toEqual({ id: conversationId });
    expect(updateCalls[0]?.[0].data.lastSequence).toEqual({ increment: 1 });
    const createData = transactionClient.message.create.mock.calls[0]?.[0].data;
    expect(createData?.conversationId).toBe(conversationId);
    expect(createData?.senderId).toBe(userId);
    expect(createData?.clientMessageId).toBe(clientMessageId);
    expect(createData?.sequence).toBe(1n);
    expect(createData?.type).toBe('TEXT');
    expect(createData?.content).toBe('hello');
    expect(createData?.createdAt).toBeInstanceOf(Date);
    expect(updateCalls[1]?.[0].where).toEqual({ id: conversationId });
    expect(updateCalls[1]?.[0].data.lastMessageAt).toBeInstanceOf(Date);
  });

  it('returns an identical retry without allocating another sequence', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.message.findUnique.mockResolvedValue(message(7n));

    await expect(
      messages.sendMessage(conversationId, userId, clientMessageId, 'hello'),
    ).resolves.toEqual({
      message: { ...message(7n), sequence: '7' },
      created: false,
    });
    expect(transactionClient.conversation.update).not.toHaveBeenCalled();
    expect(transactionClient.message.create).not.toHaveBeenCalled();
  });

  it('rejects reusing a message ID with different content', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.message.findUnique.mockResolvedValue(message(7n));

    await expect(
      messages.sendMessage(
        conversationId,
        userId,
        clientMessageId,
        'different',
      ),
    ).rejects.toMatchObject({
      response: {
        code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
        message: 'Message ID already used with different content',
      },
    });
    expect(transactionClient.conversation.update).not.toHaveBeenCalled();
  });

  it('recovers the winning message after a concurrent unique-key conflict', async () => {
    const uniqueError = new Prisma.PrismaClientKnownRequestError(
      'Unique constraint failed',
      { code: 'P2002', clientVersion: '7.10.1' },
    );
    transaction.mockImplementationOnce(() => Promise.reject(uniqueError));
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.message.findUnique.mockResolvedValue(message(9n));

    await expect(
      messages.sendMessage(conversationId, userId, clientMessageId, 'hello'),
    ).resolves.toEqual({
      message: { ...message(9n), sequence: '9' },
      created: false,
    });
  });

  it('does not disclose messages to nonmembers', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue(null);

    await expect(
      messages.sendMessage(conversationId, userId, clientMessageId, 'hello'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(transactionClient.message.findUnique).not.toHaveBeenCalled();
    expect(transactionClient.conversation.update).not.toHaveBeenCalled();
  });

  it('allows editing through five minutes after the message was sent', async () => {
    const sentAt = new Date('2026-12-07T08:00:00.000Z');
    const current = editableMessage(sentAt);
    const editedAt = new Date(sentAt.getTime() + 5 * 60 * 1000);
    jest.useFakeTimers().setSystemTime(editedAt);
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.$queryRaw.mockResolvedValue([{ id: current.id }]);
    transactionClient.message.findUniqueOrThrow.mockResolvedValue(current);
    transactionClient.message.update.mockResolvedValue({
      ...current,
      content: 'updated',
      editedAt,
    });

    await expect(
      messages.mutateMessage(conversationId, userId, current.id, {
        content: 'updated',
      }),
    ).resolves.toMatchObject({
      changed: true,
      message: { content: 'updated' },
    });
  });

  it('rejects edits after five minutes, even when the message was edited earlier', async () => {
    const sentAt = new Date('2026-12-07T08:00:00.000Z');
    const current = editableMessage(
      sentAt,
      new Date(sentAt.getTime() + 4 * 60 * 1000),
    );
    jest.useFakeTimers().setSystemTime(sentAt.getTime() + 5 * 60 * 1000 + 1);
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    transactionClient.$queryRaw.mockResolvedValue([{ id: current.id }]);
    transactionClient.message.findUniqueOrThrow.mockResolvedValue(current);

    await expect(
      messages.mutateMessage(conversationId, userId, current.id, {
        content: 'updated again',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(transactionClient.message.update).not.toHaveBeenCalled();
  });

  it('pages history by an exclusive descending sequence cursor', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    prisma.message.findMany.mockResolvedValue(
      [3n, 2n, 1n].map((sequence) => ({ ...message(sequence), hiddenBy: [] })),
    );

    await expect(
      messages.listMessages(conversationId, userId, 2, '4'),
    ).resolves.toEqual({
      items: [
        { ...message(3n), sequence: '3' },
        { ...message(2n), sequence: '2' },
      ],
      nextCursor: '2',
      hasMore: true,
    });
    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          conversationId,
          hiddenBy: { none: { userId } },
          sequence: { gt: 0n, lt: 4n },
        },
        orderBy: { sequence: 'desc' },
        take: 3,
      }),
    );
  });

  it('excludes cleared history even when the requested catch-up starts earlier', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
      clearedThroughSequence: 5n,
    });
    prisma.message.findMany.mockResolvedValue([]);

    await messages.listMessages(conversationId, userId, 2, undefined, '3');

    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId, sequence: { gt: 5n, lt: undefined } },
      }),
    );
  });

  it('pages catch-up in ascending order and rejects invalid cursors', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      id: 'member-id',
      joinedAfterSequence: 0n,
    });
    prisma.message.findMany.mockResolvedValue(
      [5n, 6n, 7n].map((sequence) => ({ ...message(sequence), hiddenBy: [] })),
    );

    await expect(
      messages.listMessages(conversationId, userId, 2, undefined, '4'),
    ).resolves.toEqual({
      items: [
        { ...message(5n), sequence: '5' },
        { ...message(6n), sequence: '6' },
      ],
      nextCursor: '6',
      hasMore: true,
    });
    expect(prisma.message.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId, sequence: { gt: 4n, lt: undefined } },
        orderBy: { sequence: 'asc' },
        take: 3,
      }),
    );

    await expect(
      messages.listMessages(conversationId, userId, 2, '1', '1'),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      messages.listMessages(
        conversationId,
        userId,
        2,
        undefined,
        '9223372036854775808',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
