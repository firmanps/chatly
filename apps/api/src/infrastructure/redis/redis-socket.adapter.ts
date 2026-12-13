import { type INestApplication, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Server, ServerOptions } from 'socket.io';
import { RedisService } from './redis.service';

class RedisSocketAdapter extends IoAdapter {
  private readonly publisher: ReturnType<RedisService['getClient']>;
  private readonly subscriber: ReturnType<RedisService['getClient']>;
  private readonly adapter: ReturnType<typeof createAdapter>;

  constructor(app: INestApplication, redis: RedisService, key: string) {
    super(app);
    this.publisher = redis.getClient().duplicate();
    this.subscriber = redis.getClient().duplicate();
    const logger = new Logger(RedisSocketAdapter.name);
    for (const client of [this.publisher, this.subscriber]) {
      client.on('error', () =>
        logger.warn('Socket.IO Redis connection unavailable'),
      );
    }
    this.adapter = createAdapter(this.publisher, this.subscriber, { key });
  }

  async connect(): Promise<void> {
    try {
      await Promise.all([this.publisher.connect(), this.subscriber.connect()]);
    } catch {
      await this.dispose();
      throw new Error('Socket.IO Redis adapter initialization failed');
    }
  }

  override createIOServer(
    port: number | undefined,
    options?: ServerOptions,
  ): Server {
    const server = super.createIOServer(port, options) as Server;
    server.adapter(this.adapter);
    return server;
  }

  override async dispose(): Promise<void> {
    this.publisher.disconnect();
    this.subscriber.disconnect();
    await super.dispose();
  }
}

export async function configureRedisSocketAdapter(
  app: INestApplication,
): Promise<void> {
  const config = app.get(ConfigService);
  if (config.get('CHAT_REDIS_ADAPTER_ENABLED') !== 'true') return;
  const key = config.get<string>(
    'CHAT_REDIS_CHANNEL_PREFIX',
    'chatly:socket.io',
  );
  const adapter = new RedisSocketAdapter(app, app.get(RedisService), key);
  await adapter.connect();
  app.useWebSocketAdapter(adapter);
}
