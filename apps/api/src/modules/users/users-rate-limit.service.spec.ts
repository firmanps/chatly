import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';
import { UsersRateLimitService } from './users-rate-limit.service';

jest.mock('@nestjs/config', () => ({ ConfigService: Symbol('ConfigService') }));

describe('UsersRateLimitService', () => {
  let limiter: UsersRateLimitService;
  const consume = jest.fn<
    Promise<void>,
    [string[], number[], number, string]
  >();

  beforeEach(async () => {
    consume.mockReset().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        UsersRateLimitService,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'test-otp-secret' },
        },
        {
          provide: RedisRateLimitService,
          useValue: { consume },
        },
      ],
    }).compile();
    limiter = module.get(UsersRateLimitService);
  });

  it('limits by user and IP without placing identities in Redis keys', async () => {
    await limiter.checkSearch('user-id', '192.0.2.1');
    const [keys, limits, seconds, unavailableMessage] = consume.mock.calls[0];

    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toContain('user-id');
    expect(keys[1]).not.toContain('192.0.2.1');
    expect([limits, seconds, unavailableMessage]).toEqual([
      [30, 120],
      60,
      'User search temporarily unavailable',
    ]);
  });

  it('forwards only a user dimension when IP is not available', async () => {
    await limiter.checkSearch('user-id', undefined);

    expect(consume.mock.calls[0][0]).toHaveLength(1);
    expect(consume.mock.calls[0][1]).toEqual([30]);
  });
});
