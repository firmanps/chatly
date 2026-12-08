import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

type PublishTyping = (
  conversationId: string,
  userId: string,
  isTyping: boolean,
) => void;

interface TypingGroup {
  conversationId: string;
  userId: string;
  timers: Map<string, NodeJS.Timeout>;
}

@Injectable()
export class ChatTypingService implements OnModuleDestroy {
  private readonly groups = new Map<string, TypingGroup>();
  private readonly ttl: number;

  constructor(config: ConfigService) {
    this.ttl = Number(config.get('CHAT_TYPING_TTL_SECONDS', '8')) * 1000;
    if (!Number.isInteger(this.ttl) || this.ttl < 5000 || this.ttl > 10000) {
      throw new Error('CHAT_TYPING_TTL_SECONDS must be between 5 and 10');
    }
  }

  start(
    socketId: string,
    conversationId: string,
    userId: string,
    publish: PublishTyping,
    publishRefresh = false,
  ): void {
    const key = `${conversationId}:${userId}`;
    const existing = this.groups.get(key);
    const group = existing ?? {
      conversationId,
      userId,
      timers: new Map<string, NodeJS.Timeout>(),
    };
    const timer = group.timers.get(socketId);
    if (timer) clearTimeout(timer);
    group.timers.set(
      socketId,
      setTimeout(
        () => this.stop(socketId, conversationId, userId, publish),
        this.ttl,
      ).unref(),
    );
    this.groups.set(key, group);
    if (!existing || publishRefresh) publish(conversationId, userId, true);
  }

  stop(
    socketId: string,
    conversationId: string,
    userId: string,
    publish: PublishTyping,
  ): void {
    const key = `${conversationId}:${userId}`;
    const group = this.groups.get(key);
    const timer = group?.timers.get(socketId);
    if (!group || !timer) return;
    clearTimeout(timer);
    group.timers.delete(socketId);
    if (group.timers.size) return;
    this.groups.delete(key);
    publish(conversationId, userId, false);
  }

  disconnect(socketId: string, publish: PublishTyping): void {
    for (const { conversationId, userId } of this.groups.values()) {
      this.stop(socketId, conversationId, userId, publish);
    }
  }

  onModuleDestroy(): void {
    for (const { timers } of this.groups.values()) {
      for (const timer of timers.values()) clearTimeout(timer);
    }
    this.groups.clear();
  }
}
