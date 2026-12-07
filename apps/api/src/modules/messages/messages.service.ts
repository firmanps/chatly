import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { Message } from '../../generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';

const messageSelect = {
  id: true,
  conversationId: true,
  clientMessageId: true,
  senderId: true,
  sequence: true,
  type: true,
  content: true,
  createdAt: true,
} satisfies Prisma.MessageSelect;

type MessageRow = Prisma.MessageGetPayload<{ select: typeof messageSelect }>;
type MessageView = Omit<Message, 'sequence'> & { sequence: string };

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
  ): Promise<SendMessageResult> {
    try {
      return await this.prisma.$transaction(async (transaction) => {
        const member = await transaction.conversationMember.findUnique({
          where: {
            conversationId_userId: { conversationId, userId: senderId },
          },
          select: { id: true },
        });
        if (!member) throw new NotFoundException('Conversation not found');

        const existing = await transaction.message.findUnique({
          where: {
            conversationId_senderId_clientMessageId: {
              conversationId,
              senderId,
              clientMessageId,
            },
          },
          select: messageSelect,
        });
        if (existing) return this.resolveRetry(existing, content);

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
            createdAt,
          },
          select: messageSelect,
        });
        await transaction.conversation.update({
          where: { id: conversationId },
          data: { lastMessageAt: createdAt },
          select: { id: true },
        });

        return { message: this.toMessageView(message), created: true };
      });
    } catch (error: unknown) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }

      const member = await this.prisma.conversationMember.findUnique({
        where: { conversationId_userId: { conversationId, userId: senderId } },
        select: { id: true },
      });
      if (!member) throw new NotFoundException('Conversation not found');

      const existing = await this.prisma.message.findUnique({
        where: {
          conversationId_senderId_clientMessageId: {
            conversationId,
            senderId,
            clientMessageId,
          },
        },
        select: messageSelect,
      });
      if (!existing) throw error;
      return this.resolveRetry(existing, content);
    }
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

    const member = await this.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: { id: true },
    });
    if (!member) throw new NotFoundException('Conversation not found');

    const isCatchUp = after !== undefined;
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        ...(beforeSequence !== undefined && {
          sequence: { lt: beforeSequence },
        }),
        ...(after !== undefined && { sequence: { gt: after } }),
      },
      orderBy: { sequence: isCatchUp ? 'asc' : 'desc' },
      take: limit + 1,
      select: messageSelect,
    });
    const hasMore = rows.length > limit;
    const items = hasMore ? rows.slice(0, limit) : rows;
    const lastItem = items.at(-1);

    return {
      items: items.map((message) => this.toMessageView(message)),
      hasMore,
      nextCursor: hasMore && lastItem ? lastItem.sequence.toString() : null,
    };
  }

  private resolveRetry(
    message: MessageRow,
    content: string,
  ): SendMessageResult {
    if (message.type !== 'TEXT' || message.content !== content) {
      throw new ConflictException({
        code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
        message: 'Message ID already used with different content',
      });
    }
    return { message: this.toMessageView(message), created: false };
  }

  private toMessageView(message: MessageRow): MessageView {
    return { ...message, sequence: message.sequence.toString() };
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
