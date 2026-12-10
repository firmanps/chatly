import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ImageStorageService } from '../../infrastructure/storage/image-storage.service';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { GroupEventsService } from './group-events.service';
import { GroupsService } from './groups.service';

jest.mock('../../infrastructure/prisma/prisma.service', () => ({
  PrismaService: Symbol('PrismaService'),
}));
jest.mock('../../infrastructure/storage/image-storage.service', () => ({
  ImageStorageService: Symbol('ImageStorageService'),
}));
jest.mock('./conversations-rate-limit.service', () => ({
  ConversationsRateLimitService: Symbol('ConversationsRateLimitService'),
}));
jest.mock('./group-events.service', () => ({
  GroupEventsService: Symbol('GroupEventsService'),
}));
jest.mock('./dto/group-conversation.dto', () => ({
  maxGroupMembers: 100,
}));

const conversationId = '00000000-0000-4000-8000-000000000001';
const adminId = '00000000-0000-4000-8000-000000000002';
const assetId = '00000000-0000-4000-8000-000000000003';
const previousAssetId = '00000000-0000-4000-8000-000000000004';
const activeAdmin = {
  id: 'membership',
  role: 'ADMIN',
  joinedAfterSequence: 0n,
  clearedThroughSequence: null,
};

describe('GroupsService avatar changes', () => {
  let groups: GroupsService;
  const transactionClient = {
    $queryRaw: jest.fn().mockResolvedValue([{ lastSequence: 0n }]),
    conversationMember: { findUnique: jest.fn() },
    conversation: {
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    mediaAsset: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const prisma = {
    $transaction: jest.fn(
      async <T>(
        callback: (transaction: typeof transactionClient) => Promise<T>,
      ) => callback(transactionClient),
    ),
  };
  const events = { publish: jest.fn() };
  const rateLimit = { checkCreateDirect: jest.fn() };
  const images = {
    prepare: jest.fn().mockResolvedValue({ bytes: Buffer.from('image') }),
    stage: jest
      .fn()
      .mockResolvedValue({ id: assetId, url: 'https://cdn.test/group.webp' }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    transactionClient.$queryRaw.mockResolvedValue([{ lastSequence: 0n }]);
    transactionClient.conversationMember.findUnique.mockResolvedValue(
      activeAdmin,
    );
    transactionClient.conversation.findUnique.mockResolvedValue({
      avatarAssetId: previousAssetId,
    });
    transactionClient.conversation.update.mockResolvedValue({
      id: conversationId,
      avatar: 'https://cdn.test/group.webp',
    });
    transactionClient.mediaAsset.updateMany.mockResolvedValue({ count: 1 });
    images.prepare.mockResolvedValue({ bytes: Buffer.from('image') });
    images.stage.mockResolvedValue({
      id: assetId,
      url: 'https://cdn.test/group.webp',
    });

    const module = await Test.createTestingModule({
      providers: [
        GroupsService,
        { provide: PrismaService, useValue: prisma },
        { provide: GroupEventsService, useValue: events },
        { provide: ConversationsRateLimitService, useValue: rateLimit },
        { provide: ImageStorageService, useValue: images },
      ],
    }).compile();
    groups = module.get(GroupsService);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('only lets active admins upload a group avatar', async () => {
    transactionClient.conversationMember.findUnique.mockResolvedValue({
      ...activeAdmin,
      role: 'MEMBER',
    });

    await expect(
      groups.changeAvatar(conversationId, adminId),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(images.prepare).not.toHaveBeenCalled();
    expect(images.stage).not.toHaveBeenCalled();
  });

  it('rechecks admin membership after upload and before committing', async () => {
    transactionClient.conversationMember.findUnique
      .mockResolvedValueOnce(activeAdmin)
      .mockResolvedValueOnce(null);

    await expect(
      groups.changeAvatar(conversationId, adminId),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(images.stage).toHaveBeenCalledTimes(1);
    expect(transactionClient.conversation.update).not.toHaveBeenCalled();
    expect(events.publish).not.toHaveBeenCalled();
  });

  it('atomically replaces the public avatar asset and publishes a group update', async () => {
    const now = new Date('2026-12-10T00:00:00.000Z');
    jest.useFakeTimers().setSystemTime(now);
    await expect(groups.changeAvatar(conversationId, adminId)).resolves.toEqual(
      {
        conversationId,
        avatar: 'https://cdn.test/group.webp',
      },
    );

    expect(transactionClient.conversation.update).toHaveBeenCalledWith({
      where: { id: conversationId },
      data: { avatar: 'https://cdn.test/group.webp', avatarAssetId: assetId },
      select: { id: true, avatar: true },
    });
    expect(transactionClient.mediaAsset.updateMany).toHaveBeenNthCalledWith(1, {
      where: {
        id: assetId,
        restricted: false,
        state: 'PENDING',
        cleanupAfter: { gt: now },
      },
      data: { state: 'ACTIVE', cleanupAfter: null },
    });
    expect(transactionClient.mediaAsset.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: previousAssetId, state: 'ACTIVE' },
      data: { state: 'DELETING', cleanupAfter: now },
    });
    expect(events.publish).toHaveBeenCalledWith({ conversationId });
  });
});
