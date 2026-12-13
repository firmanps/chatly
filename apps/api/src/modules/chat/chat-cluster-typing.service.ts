import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { RedisService } from '../../infrastructure/redis/redis.service';

const updateLease = `
local now = tonumber(ARGV[1])
local id = ARGV[2]
local ttl = tonumber(ARGV[3])
local active = ARGV[4] == '1'
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
local before = redis.call('ZCARD', KEYS[1])
if active then
  redis.call('ZADD', KEYS[1], now + ttl, id)
  redis.call('PEXPIRE', KEYS[1], ttl)
else
  redis.call('ZREM', KEYS[1], id)
end
local after = redis.call('ZCARD', KEYS[1])
if active and before == 0 then return 1 end
if not active and before > 0 and after == 0 then return 1 end
return 0
`;

@Injectable()
export class ChatClusterTypingService {
  private readonly nodeId = randomUUID();
  private readonly ttl: number;

  constructor(
    private readonly redis: RedisService,
    config: ConfigService,
  ) {
    // The local timer clears its lease first during normal operation.
    this.ttl = (Number(config.get('CHAT_TYPING_TTL_SECONDS', '8')) + 2) * 1000;
  }

  async transition(
    conversationId: string,
    userId: string,
    active: boolean,
  ): Promise<boolean> {
    const result = await this.redis
      .getClient()
      .eval(
        updateLease,
        1,
        `chat:typing:leases:${conversationId}:${userId}`,
        Date.now(),
        this.nodeId,
        this.ttl,
        active ? '1' : '0',
      );
    return Number(result) === 1;
  }
}
