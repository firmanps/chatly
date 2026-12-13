import {
  HttpException,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RedisService } from './redis.service';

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
export class RedisRateLimitService {
  constructor(private readonly redis: RedisService) {}

  async consume(
    keys: string[],
    limits: number[],
    windowSeconds: number,
    unavailableMessage: string,
  ): Promise<void> {
    if (
      keys.length === 0 ||
      keys.length !== limits.length ||
      !Number.isSafeInteger(windowSeconds) ||
      windowSeconds < 1 ||
      limits.some((limit) => !Number.isSafeInteger(limit) || limit < 1)
    ) {
      throw new Error('Invalid rate limit configuration');
    }

    let allowed: unknown;
    try {
      allowed = await this.redis
        .getClient()
        .eval(takeQuota, keys.length, ...keys, windowSeconds, ...limits);
    } catch {
      throw new ServiceUnavailableException(unavailableMessage);
    }

    if (allowed !== 1) {
      throw new HttpException(
        'Too many requests. Try again later.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
