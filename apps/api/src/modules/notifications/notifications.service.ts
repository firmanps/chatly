import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { lockGroup } from '../conversations/conversation-access';

export const notificationQueue = 'notifications';
export interface NotificationJob {
  messageId: string;
}

@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationsService.name);
  private timer?: NodeJS.Timeout;
  private dispatch?: Promise<void>;

  constructor(
    private readonly prisma: PrismaService,
    @InjectQueue(notificationQueue)
    private readonly queue: Queue<NotificationJob>,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (!this.dispatch) {
        this.dispatch = this.dispatchPending()
          .catch(() => this.logger.warn('Notification dispatch will retry'))
          .finally(() => {
            this.dispatch = undefined;
          });
      }
    }, 2000).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.dispatch;
  }

  private async dispatchPending() {
    const messages = await this.prisma.message.findMany({
      where: { notificationPending: true },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: 50,
    });
    if (!messages.length) return;
    await this.queue.addBulk(
      messages.map(({ id }) => ({
        name: 'message',
        data: { messageId: id },
        opts: { jobId: id, removeOnFail: true },
      })),
    );
  }

  async createForMessage(messageId: string) {
    await this.prisma.$transaction(async (transaction) => {
      const existing = await transaction.message.findUnique({
        where: { id: messageId },
        select: { conversationId: true },
      });
      if (!existing) return;
      await lockGroup(transaction, existing.conversationId, 'write');
      const claim = await transaction.message.updateMany({
        where: { id: messageId, notificationPending: true },
        data: { notificationPending: false },
      });
      if (!claim.count) return;
      const message = await transaction.message.findUniqueOrThrow({
        where: { id: messageId },
        select: { deletedAt: true, senderId: true, sequence: true },
      });
      if (message.deletedAt) return;
      const recipients = await transaction.conversationMember.findMany({
        where: {
          conversationId: existing.conversationId,
          leftAt: null,
          userId: { not: message.senderId },
          joinedAfterSequence: { lt: message.sequence },
          OR: [
            { clearedThroughSequence: null },
            { clearedThroughSequence: { lt: message.sequence } },
          ],
          lastReadSequence: { lt: message.sequence },
        },
        select: { userId: true },
      });
      if (recipients.length) {
        await transaction.notification.createMany({
          data: recipients.map(({ userId }) => ({ userId, messageId })),
          skipDuplicates: true,
        });
      }
    });
  }

  async list(userId: string, limit: number, before?: string) {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        messageId: string;
        conversationId: string;
        createdAt: Date;
        readAt: Date | null;
      }[]
    >`
      SELECT n.id, n.message_id AS "messageId", m.conversation_id AS "conversationId",
        n.created_at AS "createdAt", n.read_at AS "readAt"
      FROM notifications n
      JOIN messages m ON m.id = n.message_id
      JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = n.user_id
      WHERE n.user_id = ${userId}::uuid AND m.deleted_at IS NULL
        AND cm.left_at IS NULL AND m.sequence > greatest(cm.joined_after_sequence, cm.cleared_through_sequence)
        AND NOT EXISTS (
          SELECT 1 FROM hidden_messages h WHERE h.user_id = n.user_id AND h.message_id = m.id
        )
        ${
          before
            ? Prisma.sql`AND (n.created_at, n.id) < (
          SELECT created_at, id FROM notifications WHERE id = ${before}::uuid AND user_id = ${userId}::uuid
        )`
            : Prisma.empty
        }
      ORDER BY n.created_at DESC, n.id DESC
      LIMIT ${limit + 1}
    `;
    const hasMore = rows.length > limit;
    const items = rows.slice(0, limit);
    return {
      items,
      nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
      hasMore,
    };
  }

  async markRead(userId: string, id: string) {
    const [row] = await this.prisma.$queryRaw<{ id: string; readAt: Date }[]>`
      UPDATE notifications n SET read_at = COALESCE(n.read_at, CURRENT_TIMESTAMP)
      FROM messages m, conversation_members cm
      WHERE n.id = ${id}::uuid AND n.user_id = ${userId}::uuid AND m.id = n.message_id
        AND m.deleted_at IS NULL AND cm.user_id = n.user_id AND cm.conversation_id = m.conversation_id
        AND cm.left_at IS NULL AND m.sequence > greatest(cm.joined_after_sequence, cm.cleared_through_sequence)
        AND NOT EXISTS (
          SELECT 1 FROM hidden_messages h WHERE h.user_id = n.user_id AND h.message_id = m.id
        )
      RETURNING n.id, n.read_at AS "readAt"
    `;
    if (!row) throw new NotFoundException('Notification not found');
    return row;
  }
}
