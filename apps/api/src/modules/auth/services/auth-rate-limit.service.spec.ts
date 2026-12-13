import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { AuthRateLimitService } from './auth-rate-limit.service';

jest.mock('@nestjs/config', () => ({ ConfigService: Symbol('ConfigService') }));

describe('AuthRateLimitService', () => {
  let limiter: AuthRateLimitService;
  const evalScript = jest.fn<
    Promise<number>,
    [string, number, ...Array<string | number>]
  >();

  beforeEach(async () => {
    evalScript.mockReset().mockResolvedValue(1);
    const module = await Test.createTestingModule({
      providers: [
        AuthRateLimitService,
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
    limiter = module.get(AuthRateLimitService);
  });

  it('normalizes and hashes identities and keeps IP and email limits separate', async () => {
    await limiter.check('forgot', '192.0.2.1', '  NAME@example.com ');
    await limiter.check('forgot', '192.0.2.2', 'name@example.com');
    const [first, second] = evalScript.mock.calls;
    expect(first[1]).toBe(2);
    expect(first[2]).toBe(second[2]);
    expect(first[3]).not.toBe(second[3]);
    expect(first.slice(4)).toEqual([3600, 3, 20]);
    expect(first.slice(2, 4).join(' ')).not.toMatch(/example\.com|192\.0\.2/);
  });

  it('counts Google starts per IP before creating OAuth state', async () => {
    await limiter.checkGoogleStart('192.0.2.1');
    await limiter.checkGoogleStart('192.0.2.2');
    const [first, second] = evalScript.mock.calls;
    expect(first[1]).toBe(1);
    expect(first[2]).not.toBe(second[2]);
    expect(first.slice(3)).toEqual([300, 30]);
  });

  it('blocks requests over the limit and fails closed on Redis errors', async () => {
    evalScript
      .mockResolvedValueOnce(0)
      .mockRejectedValueOnce(new Error('secret'));
    await expect(
      limiter.check('reset', '192.0.2.1', 'name@example.com'),
    ).rejects.toMatchObject({ status: 429 });
    await expect(
      limiter.check('reset', '192.0.2.1', 'name@example.com'),
    ).rejects.toMatchObject({
      status: 503,
      message: 'Authentication temporarily unavailable',
    });
  });
});
