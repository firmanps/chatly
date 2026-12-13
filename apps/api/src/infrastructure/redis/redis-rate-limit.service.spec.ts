import { Test } from '@nestjs/testing';
import { RedisService } from './redis.service';
import { RedisRateLimitService } from './redis-rate-limit.service';

jest.mock('./redis.service', () => ({
  RedisService: Symbol('RedisService'),
}));

describe('RedisRateLimitService', () => {
  let rateLimit: RedisRateLimitService;
  const evalScript = jest.fn<
    Promise<number>,
    [string, number, ...Array<string | number>]
  >();

  beforeEach(async () => {
    evalScript.mockReset().mockResolvedValue(1);
    const module = await Test.createTestingModule({
      providers: [
        RedisRateLimitService,
        {
          provide: RedisService,
          useValue: { getClient: () => ({ eval: evalScript }) },
        },
      ],
    }).compile();
    rateLimit = module.get(RedisRateLimitService);
  });

  it('consumes all dimensions atomically in one Redis script', async () => {
    await rateLimit.consume(
      ['rate:user:hash', 'rate:ip:hash'],
      [30, 120],
      60,
      'Rate limiter unavailable',
    );

    expect(evalScript).toHaveBeenCalledWith(
      expect.stringContaining('INCR'),
      2,
      'rate:user:hash',
      'rate:ip:hash',
      60,
      30,
      120,
    );
  });

  it('reports quota exhaustion and fails closed on Redis errors', async () => {
    evalScript
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error('redis details'));

    await expect(
      rateLimit.consume(['rate:user:hash'], [30], 60, 'Search unavailable'),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      rateLimit.consume(['rate:user:hash'], [30], 60, 'Search unavailable'),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Search unavailable',
    });
  });
});
