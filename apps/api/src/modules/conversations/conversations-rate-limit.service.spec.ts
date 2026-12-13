import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';

jest.mock('@nestjs/config', () => ({ ConfigService: Symbol('ConfigService') }));

describe('ConversationsRateLimitService', () => {
  let limiter: ConversationsRateLimitService;
  const consume = jest.fn<
    Promise<void>,
    [string[], number[], number, string]
  >();

  beforeEach(async () => {
    consume.mockReset().mockResolvedValue(undefined);
    const module = await Test.createTestingModule({
      providers: [
        ConversationsRateLimitService,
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
    limiter = module.get(ConversationsRateLimitService);
  });

  it('limits direct creation by user and IP using hashed dimensions', async () => {
    await limiter.checkCreateDirect('user-id', '192.0.2.1');
    const [keys, limits, windowSeconds, unavailableMessage] =
      consume.mock.calls[0];

    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toContain('user-id');
    expect(keys[1]).not.toContain('192.0.2.1');
    expect([limits, windowSeconds, unavailableMessage]).toEqual([
      [30, 60],
      60,
      'Conversation service temporarily unavailable',
    ]);
  });
});
