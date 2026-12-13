import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';

@Injectable()
export class ChatRateLimitService {
  private readonly secret: string;

  constructor(
    private readonly rateLimit: RedisRateLimitService,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
  }

  async checkConnect(ip: string): Promise<void> {
    await this.consume('connect', 'ip', ip, 20);
  }

  async checkJoin(userId: string): Promise<void> {
    await this.consume('join', 'user', userId, 60);
  }

  async checkSend(userId: string): Promise<void> {
    await this.consume('send', 'user', userId, 30);
  }

  async checkTyping(userId: string): Promise<void> {
    await this.consume('typing', 'user', userId, 120);
  }

  private async consume(
    action: string,
    dimension: string,
    value: string,
    limit: number,
  ): Promise<void> {
    const identity = createHmac('sha256', this.secret)
      .update(`${dimension}:${value}`)
      .digest('hex');
    await this.rateLimit.consume(
      [`chat:rate:${action}:${identity}`],
      [limit],
      60,
      'Chat service temporarily unavailable',
    );
  }
}
