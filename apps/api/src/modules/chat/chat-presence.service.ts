import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { RedisService } from '../../infrastructure/redis/redis.service';

interface PresenceEntry {
  sockets: Set<string>;
  disconnected: Set<string>;
  pending: Promise<void>;
  lastDisconnectedAt?: Date;
}

export interface PresenceView {
  userId: string;
  status: 'online' | 'offline';
  lastSeenAt: Date | null;
}

const reconcileLeases = `
local now = tonumber(ARGV[1])
local ttl = tonumber(ARGV[2])
local removed = tonumber(ARGV[3])
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now)
for i = 4, 3 + removed do
  redis.call('ZREM', KEYS[1], ARGV[i])
end
for i = 4 + removed, #ARGV do
  redis.call('ZADD', KEYS[1], now + ttl, ARGV[i])
end
local count = redis.call('ZCARD', KEYS[1])
if #ARGV > 3 + removed then
  redis.call('PEXPIRE', KEYS[1], ttl)
end
local announced = redis.call('EXISTS', KEYS[2])
if count > 0 then
  redis.call('PSETEX', KEYS[2], ttl * 2, '1')
  return {count, 1 - announced}
end
return {0, redis.call('DEL', KEYS[2])}
`;

@Injectable()
export class ChatPresenceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ChatPresenceService.name);
  private readonly entries = new Map<string, PresenceEntry>();
  private readonly ttl: number;
  private readonly heartbeat: number;
  private timer?: NodeJS.Timeout;
  private closed = false;
  private listener?: (presence: PresenceView) => Promise<void>;

  constructor(
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.ttl = Number(config.get('CHAT_PRESENCE_TTL_SECONDS', '60')) * 1000;
    this.heartbeat = Number(config.get('CHAT_HEARTBEAT_SECONDS', '20')) * 1000;
    if (
      !Number.isSafeInteger(this.ttl) ||
      !Number.isSafeInteger(this.heartbeat) ||
      this.heartbeat < 1000 ||
      this.ttl <= this.heartbeat ||
      this.ttl > 2_147_483_647
    ) {
      throw new Error('Chat presence TTL must exceed the heartbeat interval');
    }
  }

  onModuleInit(): void {
    this.timer = setInterval(() => {
      for (const [userId, entry] of this.entries) this.schedule(userId, entry);
    }, this.heartbeat).unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await Promise.all([...this.entries.values()].map(({ pending }) => pending));
    this.entries.clear();
  }

  subscribe(listener: (presence: PresenceView) => Promise<void>): void {
    this.listener = listener;
  }

  connect(userId: string, socketId: string): void {
    if (this.closed) return;
    const entry = this.entries.get(userId) ?? {
      sockets: new Set<string>(),
      disconnected: new Set<string>(),
      pending: Promise.resolve(),
    };
    entry.sockets.add(socketId);
    this.entries.set(userId, entry);
    this.schedule(userId, entry);
  }

  disconnect(userId: string, socketId: string): void {
    const entry = this.entries.get(userId);
    if (this.closed || !entry?.sockets.delete(socketId)) return;
    entry.disconnected.add(socketId);
    entry.lastDisconnectedAt = new Date();
    this.schedule(userId, entry);
  }

  async snapshot(userId: string): Promise<PresenceView> {
    const online = await this.redis
      .getClient()
      .zcount(this.key(userId), `(${Date.now()}`, '+inf');
    if (online) return { userId, status: 'online', lastSeenAt: null };
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { lastSeenAt: true },
    });
    return { userId, status: 'offline', lastSeenAt: user.lastSeenAt };
  }

  private key(userId: string): string {
    return `chat:presence:user:${userId}`;
  }

  private schedule(userId: string, entry: PresenceEntry): void {
    entry.pending = entry.pending
      .then(async () => {
        if (!this.closed && this.entries.get(userId) === entry) {
          await this.reconcile(userId, entry);
        }
      })
      .catch(() =>
        this.logger.warn('Chat presence reconciliation unavailable'),
      );
  }

  private async reconcile(userId: string, entry: PresenceEntry): Promise<void> {
    const now = new Date();
    const removed = [...entry.disconnected];
    const active = [...entry.sockets];
    const [count, changed] = (await this.redis
      .getClient()
      .eval(
        reconcileLeases,
        2,
        this.key(userId),
        `${this.key(userId)}:announced`,
        now.getTime(),
        this.ttl,
        removed.length,
        ...removed,
        ...active,
      )) as [number, number];
    const online = Number(count) > 0;
    // Preserve the last observed activity if the API exits before a disconnect.
    const observedAt = active.length ? now : entry.lastDisconnectedAt;
    if (observedAt) {
      await this.prisma.$executeRaw`
        UPDATE users SET last_seen_at = ${observedAt}
        WHERE id = ${userId}::uuid
          AND (last_seen_at IS NULL OR last_seen_at < ${observedAt})
      `;
    }
    for (const socketId of removed) entry.disconnected.delete(socketId);
    if (changed) {
      await this.listener?.({
        userId,
        status: online ? 'online' : 'offline',
        lastSeenAt: online ? null : (observedAt ?? null),
      });
    }
    if (!online && !entry.sockets.size && !entry.disconnected.size)
      this.entries.delete(userId);
  }
}
