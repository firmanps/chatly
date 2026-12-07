import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { RedisService } from '../../infrastructure/redis/redis.service';
import { UsersRateLimitService } from './users-rate-limit.service';

jest.mock('@nestjs/config', () => ({ ConfigService: Symbol('ConfigService') }));

describe('UsersRateLimitService', () => {
  let limiter: UsersRateLimitService;
  const evalScript = jest.fn<
    Promise<number>,
    [string, number, ...Array<string | number>]
  >();

  beforeEach(async () => {
    evalScript.mockReset().mockResolvedValue(1);
    const module = await Test.createTestingModule({
      providers: [
        UsersRateLimitService,
        {
          provide: ConfigService,
          useValue: { getOrThrow: () => 'test-otp-secret' },
        },
        {
          provide: RedisService,
          useValue: { getClient: () => ({ eval: evalScript }) },
        },
      ],
    }).compile();
    limiter = module.get(UsersRateLimitService);
  });

  it('limits by user and IP without placing identities in Redis keys', async () => {
    await limiter.checkSearch('user-id', '192.0.2.1');
    const [script, keyCount, userKey, ipKey, seconds, userLimit, ipLimit] =
      evalScript.mock.calls[0];

    expect(script).toContain('INCR');
    expect(keyCount).toBe(2);
    expect(userKey).not.toContain('user-id');
    expect(ipKey).not.toContain('192.0.2.1');
    expect([seconds, userLimit, ipLimit]).toEqual([60, 30, 120]);
  });

  it('returns 429 at the quota and fails closed if Redis is unavailable', async () => {
    evalScript
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error('redis details'));

    await expect(
      limiter.checkSearch('user-id', '192.0.2.1'),
    ).rejects.toMatchObject({
      status: 429,
    });
    await expect(
      limiter.checkSearch('user-id', '192.0.2.1'),
    ).rejects.toMatchObject({
      status: 503,
      message: 'User search temporarily unavailable',
    });
  });
});
