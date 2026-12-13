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
  activateAsset,
  retireAsset,
} from '../../infrastructure/storage/media-asset-state';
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
  attachment: {
    select: {
      id: true,
      assetId: true,
      mimeType: true,
      sizeBytes: true,
      width: true,
      height: true,
    },
  },
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
export type MessageView = Omit<
  MessageRow,
  'sequence' | 'replyTo' | 'attachment'
> & {
  sequence: string;
  replyTo: Omit<NonNullable<MessageRow['replyTo']>, 'sequence'> | null;
  attachment?:
    | (Omit<NonNullable<MessageRow['attachment']>, 'assetId'> & { url: string })
    | null;
};
const retrySelect = { ...messageSelect, originalPayloadHash: true };

function payloadHash(content: string | null, replyToId: string | null) {
  return createHash('sha256')
    .update(JSON.stringify([content, replyToId]))
    .digest('hex');
}

export interface ImageAttachmentInput {
  assetId: string;
  mimeType: string;
  sizeBytes: number;
  width: number;
  height: number;
}

type SendPayload =
  | { type: 'TEXT'; content: string }
  | { type: 'IMAGE'; fingerprint: string; attachment: ImageAttachmentInput };

export interface SendMessageResult {
  message: MessageView;
  created: boolean;
}

export interface ListMessagesResult {
  items: MessageView[];
  nextCursor: string | null;
  hasMore: boolean;
  hiddenIds?: string[];
  lastSequence?: string;
}

const maxDatabaseBigInt = 9223372036854775807n;
const messageEditWindowMs = 5 * 60 * 1000;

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
    return this.persistMessage(
      conversationId,
      senderId,
      clientMessageId,
      { type: 'TEXT', content },
      replyToId,
    );
  }

  async sendImage(
    conversationId: string,
    senderId: string,
    clientMessageId: string,
    fingerprint: string,
    attachment: ImageAttachmentInput,
    replyToId?: string,
  ) {
    return this.persistMessage(
      conversationId,
      senderId,
      clientMessageId,
      { type: 'IMAGE', fingerprint, attachment },
      replyToId,
    );
  }

  async checkImageRetry(
    conversationId: string,
    senderId: string,
    clientMessageId: string,
    fingerprint: string,
    replyToId?: string,
  ) {
    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const { visibleAfterSequence: joinedAfterSequence } =
        await requireActiveMember(transaction, conversationId, senderId);
      const targetId = replyToId?.toLowerCase() ?? null;
      const existing = await this.findRetry(
        transaction,
        conversationId,
        senderId,
        clientMessageId,
      );
      if (existing)
        return this.resolveRetry(
          existing,
          payloadHash(fingerprint, targetId),
          joinedAfterSequence,
          'IMAGE',
        );
      await this.validateReply(
        transaction,
        conversationId,
        targetId,
        joinedAfterSequence,
      );
      return null;
    });
  }

  private async persistMessage(
    conversationId: string,
    senderId: string,
    clientMessageId: string,
    payload: SendPayload,
    replyToId?: string,
  ): Promise<SendMessageResult> {
    const targetId = replyToId?.toLowerCase() ?? null;
    const hash = payloadHash(
      payload.type === 'TEXT' ? payload.content : payload.fingerprint,
      targetId,
    );
    try {
      return await this.prisma.$transaction(async (transaction) => {
        await lockGroup(transaction, conversationId, 'write');
        const { visibleAfterSequence: joinedAfterSequence } =
          await requireActiveMember(transaction, conversationId, senderId);

        const existing = await this.findRetry(
          transaction,
          conversationId,
          senderId,
          clientMessageId,
        );
        if (existing)
          return this.resolveRetry(
            existing,
            hash,
            joinedAfterSequence,
            payload.type,
          );

        await this.validateReply(
          transaction,
          conversationId,
          targetId,
          joinedAfterSequence,
        );
        if (payload.type === 'IMAGE')
          await activateAsset(transaction, payload.attachment.assetId, true);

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
            type: payload.type,
            content: payload.type === 'TEXT' ? payload.content : null,
            ...(payload.type === 'IMAGE' && {
              attachment: { create: payload.attachment },
            }),
            replyToId: targetId,
            originalPayloadHash: hash,
            notificationPending: true,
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
        const { visibleAfterSequence: joinedAfterSequence } =
          await requireActiveMember(transaction, conversationId, senderId);

        const existing = await this.findRetry(
          transaction,
          conversationId,
          senderId,
          clientMessageId,
        );
        if (!existing) throw error;
        return this.resolveRetry(
          existing,
          hash,
          joinedAfterSequence,
          payload.type,
        );
      });
    }
  }

  private findRetry(
    transaction: Prisma.TransactionClient,
    conversationId: string,
    senderId: string,
    clientMessageId: string,
  ) {
    return transaction.message.findUnique({
      where: {
        conversationId_senderId_clientMessageId: {
          conversationId,
          senderId,
          clientMessageId,
        },
      },
      select: retrySelect,
    });
  }

  private async validateReply(
    transaction: Prisma.TransactionClient,
    conversationId: string,
    targetId: string | null,
    floor: bigint,
  ) {
    if (
      targetId &&
      !(await transaction.message.findFirst({
        where: { id: targetId, conversationId, sequence: { gt: floor } },
        select: { id: true },
      }))
    )
      throw new NotFoundException('Reply target not found');
  }

  async mutateMessage(
    conversationId: string,
    userId: string,
    messageId: string,
    mutation: { content: string } | { delete: true },
  ): Promise<{ message: MessageView; changed: boolean }> {
    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'write');
      const { visibleAfterSequence: joinedAfterSequence } =
        await requireActiveMember(transaction, conversationId, userId);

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
      if ('content' in mutation && current.type === 'IMAGE') {
        throw new ConflictException('Image messages cannot be edited');
      }
      if (
        'content' in mutation &&
        Date.now() - current.createdAt.getTime() > messageEditWindowMs
      ) {
        throw new ConflictException(
          'Messages can only be edited within 5 minutes of sending',
        );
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
      const assetId = current.attachment?.assetId;
      if ('delete' in mutation && assetId && current.attachment) {
        await transaction.attachment.update({
          where: { id: current.attachment.id },
          data: { assetId: null },
        });
        await retireAsset(transaction, assetId);
      }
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

  async hideMessage(conversationId: string, userId: string, messageId: string) {
    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'write');
      const { visibleAfterSequence: joinedAfterSequence } =
        await requireActiveMember(transaction, conversationId, userId);
      const message = await transaction.message.findFirst({
        where: {
          id: messageId,
          conversationId,
          sequence: { gt: joinedAfterSequence },
        },
        select: { id: true },
      });
      if (!message) throw new NotFoundException('Message not found');
      const result = await transaction.hiddenMessage.createMany({
        data: [{ userId, messageId: message.id }],
        skipDuplicates: true,
      });
      return {
        changed: result.count > 0,
        data: { conversationId, messageId: message.id, userId },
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
      if (sequence <= member.visibleAfterSequence)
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
    search?: string,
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
      const { visibleAfterSequence: joinedAfterSequence } =
        await requireActiveMember(transaction, conversationId, userId);

      const isCatchUp = after !== undefined;
      const rows = await transaction.message.findMany({
        where: {
          conversationId,
          ...(!isCatchUp && { hiddenBy: { none: { userId } } }),
          sequence: {
            gt:
              after !== undefined && after > joinedAfterSequence
                ? after
                : joinedAfterSequence,
            lt: beforeSequence,
          },
          ...(search !== undefined && {
            type: 'TEXT',
            deletedAt: null,
            content: {
              contains: search.replace(/[\\%_]/g, '\\$&'),
              mode: 'insensitive',
            },
          }),
        },
        orderBy: { sequence: isCatchUp ? 'asc' : 'desc' },
        take: limit + 1,
        select: {
          ...messageSelect,
          hiddenBy: { where: { userId }, select: { userId: true } },
          replyTo: {
            select: {
              ...messageSelect.replyTo.select,
              hiddenBy: { where: { userId }, select: { userId: true } },
            },
          },
        },
      });
      const hasMore = rows.length > limit;
      const items = hasMore ? rows.slice(0, limit) : rows;
      const lastItem = items.at(-1);
      const hiddenIds = isCatchUp
        ? items.filter(({ hiddenBy }) => hiddenBy.length).map(({ id }) => id)
        : [];

      return {
        items: items.flatMap(({ hiddenBy, replyTo, ...message }) =>
          hiddenBy.length
            ? []
            : [
                this.toMessageView(
                  {
                    ...message,
                    replyTo: replyTo?.hiddenBy.length ? null : replyTo,
                  },
                  joinedAfterSequence,
                ),
              ],
        ),
        ...(hiddenIds.length && {
          hiddenIds,
          lastSequence: lastItem?.sequence.toString(),
        }),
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
    type: MessageRow['type'],
  ): SendMessageResult {
    if (message.sequence <= joinedAfterSequence)
      throw new ConflictException({
        code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
        message: 'Message ID already used',
      });
    if (
      message.type !== type ||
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
    const { attachment, ...publicMessage } = message;
    return {
      ...publicMessage,
      sequence: message.sequence.toString(),
      replyToId: visibleReply?.id ?? null,
      replyTo: visibleReply,
      ...(message.type === 'IMAGE' && {
        attachment:
          attachment && attachment.assetId && !message.deletedAt
            ? {
                id: attachment.id,
                mimeType: attachment.mimeType,
                width: attachment.width,
                height: attachment.height,
                sizeBytes: attachment.sizeBytes,
                url: `/conversations/${message.conversationId}/attachments/${attachment.id}`,
              }
            : null,
      }),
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
