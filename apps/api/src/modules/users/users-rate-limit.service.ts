import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { RedisService } from '../../infrastructure/redis/redis.service';

const SEARCH_WINDOW_SECONDS = 60;
const SEARCH_USER_LIMIT = 30;
const SEARCH_IP_LIMIT = 120;

const takeQuota = `
  for i, key in ipairs(KEYS) do
    local count = tonumber(redis.call('GET', key) or '0')
    if count >= tonumber(ARGV[i + 1]) then return 0 end
  end
  for _, key in ipairs(KEYS) do
    if redis.call('INCR', key) == 1 then redis.call('EXPIRE', key, ARGV[1]) end
  end
  return 1
`;

@Injectable()
export class UsersRateLimitService {
  private readonly secret: string;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('OTP_SECRET');
  }

  async checkSearch(userId: string, ip: string | undefined): Promise<void> {
    const keys = [this.key('user', userId)];
    const limits = [SEARCH_USER_LIMIT];
    if (ip) {
      keys.push(this.key('ip', ip));
      limits.push(SEARCH_IP_LIMIT);
    }

    let allowed: unknown;
    try {
      allowed = await this.redis
        .getClient()
        .eval(
          takeQuota,
          keys.length,
          ...keys,
          SEARCH_WINDOW_SECONDS,
          ...limits,
        );
    } catch {
      throw new ServiceUnavailableException(
        'User search temporarily unavailable',
      );
    }

    if (allowed !== 1) {
      throw new HttpException(
        'Too many requests. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  private key(dimension: string, value: string): string {
    const hash = createHmac('sha256', this.secret)
      .update(`users:search:${dimension}:${value}`)
      .digest('hex');
    return `users:rate:search:${dimension}:${hash}`;
  }
}
