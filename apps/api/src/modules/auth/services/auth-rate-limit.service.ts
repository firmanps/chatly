import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { RedisService } from '../../../infrastructure/redis/redis.service';

const policies = {
  register: { ip: 60, identity: 5, seconds: 3600 },
  login: { ip: 60, identity: 10, seconds: 900 },
  resend: { ip: 60, identity: 8, seconds: 900 },
  verify: { ip: 100, identity: 15, seconds: 900 },
  'verify-email': { ip: 100, identity: 20, seconds: 900 },
  forgot: { ip: 20, identity: 3, seconds: 3600 },
  reset: { ip: 30, identity: 10, seconds: 3600 },
  link: { ip: 30, identity: 10, seconds: 900 },
};

const take = `
  local retryAfter = 0
  for i, key in ipairs(KEYS) do
    local count = tonumber(redis.call('GET', key) or '0')
    if count >= tonumber(ARGV[i + 1]) then
      local ttl = redis.call('PTTL', key)
      if ttl == -1 then ttl = tonumber(ARGV[1]) * 1000 end
      retryAfter = math.max(retryAfter, math.max(1, math.ceil(ttl / 1000)))
    end
  end
  if retryAfter > 0 then return -retryAfter end
  for _, key in ipairs(KEYS) do
    if redis.call('INCR', key) == 1 then redis.call('EXPIRE', key, ARGV[1]) end
  end
  return 1
`;

@Injectable()
export class AuthRateLimitService {
  private readonly secret: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('OTP_SECRET');
  }

  async check(
    action: keyof typeof policies,
    ip: string | undefined,
    identity: string,
  ) {
    const { seconds, identity: identityLimit, ip: ipLimit } = policies[action];
    const keys = [this.key(action, 'identity', identity.trim().toLowerCase())];
    const limits = [identityLimit];
    if (ip) {
      keys.push(this.key(action, 'ip', ip));
      limits.push(ipLimit);
    }
    await this.takeQuota(keys, limits, seconds);
  }

  async checkGoogleStart(ip: string | undefined) {
    await this.takeQuota(
      [this.key('google-start', 'ip', ip ?? 'unknown')],
      [30],
      300,
    );
  }

  private async takeQuota(keys: string[], limits: number[], seconds: number) {
    let allowed: unknown;
    try {
      allowed = await this.redis
        .getClient()
        .eval(take, keys.length, ...keys, seconds, ...limits);
    } catch {
      throw new ServiceUnavailableException(
        'Authentication temporarily unavailable',
      );
    }
    if (allowed !== 1) {
      throw new HttpException(
        {
          message: 'Too many requests. Try again later.',
          retryAfter:
            typeof allowed === 'number' && allowed < 0 ? -allowed : seconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private key(action: string, dimension: string, value: string) {
    const hash = createHmac('sha256', this.secret)
      .update(`rate:${dimension}:${value}`)
      .digest('hex');
    return `auth:rate:${action}:${dimension}:${hash}`;
  }
}
