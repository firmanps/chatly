import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';

const SEARCH_WINDOW_SECONDS = 60;
const SEARCH_USER_LIMIT = 30;
const SEARCH_IP_LIMIT = 120;

@Injectable()
export class UsersRateLimitService {
  private readonly secret: string;

  constructor(
    private readonly rateLimit: RedisRateLimitService,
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

    await this.rateLimit.consume(
      keys,
      limits,
      SEARCH_WINDOW_SECONDS,
      'User search temporarily unavailable',
    );
  }

  private key(dimension: string, value: string): string {
    const hash = createHmac('sha256', this.secret)
      .update(`users:search:${dimension}:${value}`)
      .digest('hex');
    return `users:rate:search:${dimension}:${hash}`;
  }
}
