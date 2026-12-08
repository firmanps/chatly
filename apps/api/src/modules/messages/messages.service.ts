import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  lockGroup,
  requireActiveMember,
} from '../conversations/conversation-access';

const messageSelect = {
  id: true,
  conversationId: true,
  clientMessageId: true,
  senderId: true,
  sequence: true,
  type: true,
  content: true,
  createdAt: true,
  editedAt: true,
  deletedAt: true,
  replyToId: true,
  replyTo: {
    select: { id: true, senderId: true, deletedAt: true, sequence: true },
  },
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
export type MessageView = Omit<MessageRow, 'sequence' | 'replyTo'> & {
  sequence: string;
  replyTo: Omit<NonNullable<MessageRow['replyTo']>, 'sequence'> | null;
};
const retrySelect = { ...messageSelect, originalPayloadHash: true };

function payloadHash(content: string | null, replyToId: string | null) {
  return createHash('sha256')
    .update(JSON.stringify([content, replyToId]))
    .digest('hex');
}

export interface SendMessageResult {
  message: MessageView;
  created: boolean;
}

export interface ListMessagesResult {
  items: MessageView[];
  nextCursor: string | null;
  hasMore: boolean;
}

const maxDatabaseBigInt = 9223372036854775807n;

@Injectable()
export class MessagesService {
  constructor(private readonly prisma: PrismaService) {}

  async sendMessage(
    conversationId: string,
    senderId: string,
    clientMessageId: string,
    content: string,
    replyToId?: string,
  ): Promise<SendMessageResult> {
    const targetId = replyToId?.toLowerCase() ?? null;
    const hash = payloadHash(content, targetId);
    try {
      return await this.prisma.$transaction(async (transaction) => {
        await lockGroup(transaction, conversationId, 'write');
        const { joinedAfterSequence } = await requireActiveMember(
          transaction,
          conversationId,
          senderId,
        );

        const existing = await transaction.message.findUnique({
          where: {
            conversationId_senderId_clientMessageId: {
              conversationId,
              senderId,
              clientMessageId,
            },
          },
          select: retrySelect,
        });
        if (existing)
          return this.resolveRetry(existing, hash, joinedAfterSequence);

        if (
          targetId &&
          !(await transaction.message.findFirst({
            where: {
              id: targetId,
              conversationId,
              sequence: { gt: joinedAfterSequence },
            },
            select: { id: true },
          }))
        ) {
          throw new NotFoundException('Reply target not found');
        }

        const conversation = await transaction.conversation.update({
          where: { id: conversationId },
          data: { lastSequence: { increment: 1 } },
          select: { lastSequence: true },
        });
        const createdAt = new Date();
        const message = await transaction.message.create({
          data: {
            conversationId,
            senderId,
            clientMessageId,
            sequence: conversation.lastSequence,
            type: 'TEXT',
            content,
            replyToId: targetId,
            originalPayloadHash: hash,
            createdAt,
          },
          select: messageSelect,
        });
        await transaction.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: createdAt },
          select: { id: true },
        });

        return {
          message: this.toMessageView(message, joinedAfterSequence),
          created: true,
        };
      });
    } catch (error: unknown) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }

      return this.prisma.$transaction(async (transaction) => {
        await lockGroup(transaction, conversationId, 'read');
        const { joinedAfterSequence } = await requireActiveMember(
          transaction,
          conversationId,
          senderId,
        );

        const existing = await transaction.message.findUnique({
          where: {
            conversationId_senderId_clientMessageId: {
              conversationId,
              senderId,
              clientMessageId,
            },
          },
          select: retrySelect,
        });
        if (!existing) throw error;
        return this.resolveRetry(existing, hash, joinedAfterSequence);
      });
    }
  }

  async mutateMessage(
    conversationId: string,
    userId: string,
    messageId: string,
    mutation: { content: string } | { delete: true },
  ): Promise<{ message: MessageView; changed: boolean }> {
    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'write');
      const { joinedAfterSequence } = await requireActiveMember(
        transaction,
        conversationId,
        userId,
      );

      // Serialize edit/delete and preserve the original hash for pre-Phase 6 rows.
      const locked = await transaction.$queryRaw<{ id: string }[]>`
        SELECT id FROM messages
        WHERE id = ${messageId}::uuid
          AND conversation_id = ${conversationId}::uuid
          AND sender_id = ${userId}::uuid
          AND sequence > ${joinedAfterSequence}
        FOR UPDATE
      `;
      if (!locked.length) throw new NotFoundException('Message not found');
      const { originalPayloadHash, ...current } =
        await transaction.message.findUniqueOrThrow({
          where: { id: messageId },
          select: retrySelect,
        });
      if ('content' in mutation && current.deletedAt) {
        throw new ConflictException('Message was deleted');
      }
      if (
        current.deletedAt ||
        ('content' in mutation && mutation.content === current.content)
      ) {
        return {
          message: this.toMessageView(current, joinedAfterSequence),
          changed: false,
        };
      }

      const now = new Date(
        Math.max(
          Date.now(),
          (current.editedAt ?? current.createdAt).getTime() + 1,
        ),
      );
      const message = await transaction.message.update({
        where: { id: messageId },
        data: {
          originalPayloadHash:
            originalPayloadHash ??
            payloadHash(current.content, current.replyToId),
          ...('content' in mutation
            ? { content: mutation.content, editedAt: now }
            : { content: null, deletedAt: now }),
        },
        select: messageSelect,
      });
      return {
        message: this.toMessageView(message, joinedAfterSequence),
        changed: true,
      };
    });
  }

  async markRead(conversationId: string, userId: string, value: string) {
    const sequence = this.parseSequence(value, 'read');
    return this.prisma.$transaction(async (transaction) => {
      const key = { conversationId, userId };
      await lockGroup(transaction, conversationId, 'write');
      const member = await requireActiveMember(
        transaction,
        conversationId,
        userId,
      );
      if (sequence <= member.joinedAfterSequence)
        throw new BadRequestException('Invalid read sequence');
      const message = await transaction.message.findUnique({
        where: { conversationId_sequence: { conversationId, sequence } },
        select: { id: true },
      });
      if (!message) throw new BadRequestException('Invalid read sequence');

      const update = await transaction.conversationMember.updateMany({
        where: { ...key, lastReadSequence: { lt: sequence } },
        data: { lastReadSequence: sequence },
      });
      const current = await transaction.conversationMember.findUniqueOrThrow({
        where: { conversationId_userId: key },
        select: { lastReadSequence: true },
      });
      return {
        changed: update.count > 0,
        data: {
          conversationId,
          userId,
          sequence: current.lastReadSequence.toString(),
        },
      };
    });
  }

  async listMessages(
    conversationId: string,
    userId: string,
    limit: number,
    before?: string,
    afterSequence?: string,
  ): Promise<ListMessagesResult> {
    if (before !== undefined && afterSequence !== undefined) {
      throw new BadRequestException(
        'before and afterSequence cannot be used together',
      );
    }

    const beforeSequence =
      before === undefined ? undefined : this.parseSequence(before, 'before');
    const after =
      afterSequence === undefined
        ? undefined
        : this.parseSequence(afterSequence, 'afterSequence');

    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const { joinedAfterSequence } = await requireActiveMember(
        transaction,
        conversationId,
        userId,
      );

      const isCatchUp = after !== undefined;
      const rows = await transaction.message.findMany({
        where: {
          conversationId,
          sequence: {
            gt:
              after !== undefined && after > joinedAfterSequence
                ? after
                : joinedAfterSequence,
            lt: beforeSequence,
          },
        },
        orderBy: { sequence: isCatchUp ? 'asc' : 'desc' },
        take: limit + 1,
        select: messageSelect,
      });
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const lastItem = items.at(-1);

      return {
        items: items.map((message) =>
          this.toMessageView(message, joinedAfterSequence),
        ),
        hasMore,
        nextCursor: hasMore && lastItem ? lastItem.sequence.toString() : null,
      };
    });
  }

  private resolveRetry(
    {
      originalPayloadHash,
      ...message
    }: MessageRow & { originalPayloadHash: string | null },
    hash: string,
    joinedAfterSequence: bigint,
  ): SendMessageResult {
    if (message.sequence <= joinedAfterSequence)
      throw new ConflictException({
        code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
        message: 'Message ID already used',
      });
    if (
      message.type !== 'TEXT' ||
      (originalPayloadHash ??
        payloadHash(message.content, message.replyToId ?? null)) !== hash
    ) {
      throw new ConflictException({
        code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
        message: 'Message ID already used with different content',
      });
    }
    return {
      message: this.toMessageView(message, joinedAfterSequence),
      created: false,
    };
  }

  private toMessageView(
    message: MessageRow,
    joinedAfterSequence: bigint,
  ): MessageView {
    const reply = message.replyTo;
    const visibleReply =
      reply && reply.sequence > joinedAfterSequence
        ? { id: reply.id, senderId: reply.senderId, deletedAt: reply.deletedAt }
        : null;
    return {
      ...message,
      sequence: message.sequence.toString(),
      replyToId: visibleReply?.id ?? null,
      replyTo: visibleReply,
    };
  }

  private parseSequence(value: string, field: string): bigint {
    if (!/^(0|[1-9]\d*)$/.test(value) || value.length > 19) {
      throw new BadRequestException(`Invalid ${field} sequence`);
    }
    const sequence = BigInt(value);
    if (sequence > maxDatabaseBigInt) {
      throw new BadRequestException(`Invalid ${field} sequence`);
    }
    return sequence;
  }
}
