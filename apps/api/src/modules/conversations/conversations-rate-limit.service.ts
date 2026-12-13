import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';

const CREATE_WINDOW_SECONDS = 60;
const CREATE_USER_LIMIT = 30;
const CREATE_IP_LIMIT = 60;

@Injectable()
export class ConversationsRateLimitService {
  private readonly secret: string;

  constructor(
    private readonly rateLimit: RedisRateLimitService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('OTP_SECRET');
  }

  async checkCreateDirect(
    userId: string,
    ip: string | undefined,
  ): Promise<void> {
    const keys = [this.key('user', userId)];
    const limits = [CREATE_USER_LIMIT];
    if (ip) {
      keys.push(this.key('ip', ip));
      limits.push(CREATE_IP_LIMIT);
    }

    await this.rateLimit.consume(
      keys,
      limits,
      CREATE_WINDOW_SECONDS,
      'Conversation service temporarily unavailable',
    );
  }

  async checkSearch(userId: string) {
    await this.rateLimit.consume(
      [`conversations:search:${userId}`],
      [90],
      60,
      'Conversation search temporarily unavailable',
    );
  }

  private key(dimension: string, value: string): string {
    const hash = createHmac('sha256', this.secret)
      .update(`conversations:create-direct:${dimension}:${value}`)
      .digest('hex');
    return `conversations:rate:create-direct:${dimension}:${hash}`;
  }
}
