import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly redis: Redis;
  private readonly logger = new Logger(RedisService.name);

  constructor(private readonly configService: ConfigService) {
    this.redis = new Redis(this.configService.getOrThrow<string>('REDIS_URL'), {
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      connectTimeout: 5000,
      commandTimeout: 5000,
      enableOfflineQueue: false,
    });

    this.redis.on('ready', () => {
      this.logger.log('Redis connected successfully');
    });

    this.redis.on('error', () => {
      this.logger.error('Redis connection error');
    });

    this.redis.on('reconnecting', () => {
      this.logger.warn('Redis reconnecting...');
    });
  }

  async onModuleInit(): Promise<void> {
    try {
      await this.redis.connect();
      if (this.configService.get('NODE_ENV') === 'production') {
        const memory = await this.redis.info('memory');
        if (!/^maxmemory_policy:noeviction\r?$/m.test(memory)) {
          throw new Error('Redis must use the noeviction policy');
        }
      }
    } catch {
      this.redis.disconnect();
      throw new Error(
        'Redis initialization failed; check connectivity and the noeviction policy',
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    try {
      if (this.redis.status === 'ready') {
        await this.redis.quit();
      }
    } finally {
      this.redis.disconnect();
    }
  }

  getClient(): Redis {
    return this.redis;
  }

  async set(key: string, value: string, ttl?: number): Promise<void> {
    if (ttl !== undefined) {
      await this.redis.set(key, value, 'EX', ttl);
    } else {
      await this.redis.set(key, value);
    }
  }

  async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  async del(key: string): Promise<number> {
    return this.redis.del(key);
  }

  async exists(key: string): Promise<boolean> {
    return (await this.redis.exists(key)) > 0;
  }

  async ttl(key: string): Promise<number> {
    return this.redis.ttl(key);
  }

  async ping(): Promise<string> {
    return this.redis.ping();
  }
}
