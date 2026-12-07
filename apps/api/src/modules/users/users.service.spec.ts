import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { UsersRateLimitService } from './users-rate-limit.service';
import { UsersService } from './users.service';

jest.mock('../../infrastructure/prisma/prisma.service', () => ({
  PrismaService: Symbol('PrismaService'),
}));
jest.mock('./users-rate-limit.service', () => ({
  UsersRateLimitService: Symbol('UsersRateLimitService'),
}));

describe('UsersService', () => {
  let users: UsersService;
  type UserSummary = { id: string; name: string; avatar: string | null };
  const prisma = {
    user: {
      update: jest.fn<Promise<UserSummary>, [Prisma.UserUpdateArgs]>(),
      findFirst: jest.fn<
        Promise<UserSummary | null>,
        [Prisma.UserFindFirstArgs]
      >(),
      findMany: jest.fn<Promise<UserSummary[]>, [Prisma.UserFindManyArgs]>(),
    },
  };
  const rateLimit = { checkSearch: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    const module = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: PrismaService, useValue: prisma },
        { provide: UsersRateLimitService, useValue: rateLimit },
      ],
    }).compile();
    users = module.get(UsersService);
  });

  it('updates only the name and selects only public profile fields', async () => {
    prisma.user.update.mockResolvedValue({
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Updated',
      avatar: null,
    });

    await users.updateProfile(
      '00000000-0000-4000-8000-000000000001',
      'Updated',
    );

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: '00000000-0000-4000-8000-000000000001' },
      data: { name: 'Updated' },
      select: { id: true, name: true, avatar: true },
    });
  });

  it('searches verified users other than the caller and returns a stable page', async () => {
    prisma.user.findMany.mockResolvedValue([
      {
        id: '00000000-0000-4000-8000-000000000002',
        name: 'Andi',
        avatar: null,
      },
      {
        id: '00000000-0000-4000-8000-000000000003',
        name: 'Andini',
        avatar: null,
      },
    ]);

    const result = await users.search(
      '00000000-0000-4000-8000-000000000001',
      'andi',
      1,
      undefined,
      '192.0.2.1',
    );

    expect(rateLimit.checkSearch).toHaveBeenCalledWith(
      '00000000-0000-4000-8000-000000000001',
      '192.0.2.1',
    );
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          emailVerifiedAt: { not: null },
          id: { not: '00000000-0000-4000-8000-000000000001' },
          name: { contains: 'andi', mode: 'insensitive' },
        },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        take: 2,
        select: { id: true, name: true, avatar: true },
      }),
    );
    expect(result.items).toEqual([
      {
        id: '00000000-0000-4000-8000-000000000002',
        name: 'Andi',
        avatar: null,
      },
    ]);
    expect(result.hasMore).toBe(true);
    expect(typeof result.nextCursor).toBe('string');
  });

  it('rejects malformed search cursors', async () => {
    await expect(
      users.search(
        '00000000-0000-4000-8000-000000000001',
        'andi',
        20,
        'not-a-cursor',
        undefined,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it('uses the cursor as an exclusive name and ID position', async () => {
    const cursor = Buffer.from(
      JSON.stringify({
        name: 'Andi',
        id: '00000000-0000-4000-8000-000000000002',
      }),
    ).toString('base64url');
    prisma.user.findMany.mockResolvedValue([]);

    await users.search(
      '00000000-0000-4000-8000-000000000001',
      'andi',
      20,
      cursor,
      undefined,
    );

    expect(prisma.user.findMany.mock.calls[0][0].where?.OR).toEqual([
      { name: { gt: 'Andi' } },
      {
        name: 'Andi',
        id: { gt: '00000000-0000-4000-8000-000000000002' },
      },
    ]);
  });

  it('does not expose missing or unverified profiles', async () => {
    prisma.user.findFirst.mockResolvedValue(null);

    await expect(
      users.findPublicProfile('00000000-0000-4000-8000-000000000002'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.user.findFirst).toHaveBeenCalledWith({
      where: {
        id: '00000000-0000-4000-8000-000000000002',
        emailVerifiedAt: { not: null },
      },
      select: { id: true, name: true, avatar: true },
    });
  });
});
