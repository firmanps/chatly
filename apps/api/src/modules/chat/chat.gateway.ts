import { parse as parseCookie } from 'cookie';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  OnModuleDestroy,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  Ack,
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import type { IncomingMessage } from 'node:http';
import type { Namespace, Socket } from 'socket.io';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { SessionRevocationNotifier } from '../auth/services/session-revocation.notifier';
import { SessionService } from '../auth/services/session.service';
import { MessagesService } from '../messages/messages.service';
import { ChatSendMessageDto, ConversationRoomDto } from './dto/chat-events.dto';
import { ChatRateLimitService } from './chat-rate-limit.service';

const maximumSocketPayloadBytes = 16 * 1024;
const maximumTimeoutMs = 2_147_483_647;

interface ChatIdentity {
  userId: string;
  sessionId: string;
  expiresAt: number;
  payload: unknown;
}

type ChatAck =
  | { success: true; data?: unknown }
  | { success: false; code: string; message: string };
type AckCallback = (response: ChatAck) => void;

function isAllowedOrigin(origin: string | undefined, frontendUrl: string) {
  if (!origin || !frontendUrl) return false;
  try {
    return new URL(frontendUrl).origin === origin;
  } catch {
    return false;
  }
}

function socketCorsOrigin(
  origin: string | undefined,
  callback: (error: Error | null, allowed?: boolean) => void,
): void {
  callback(null, isAllowedOrigin(origin, process.env.FRONTEND_URL ?? ''));
}

function userRoom(userId: string): string {
  return `user:${userId}`;
}

function sessionRoom(sessionId: string): string {
  return `session:${sessionId}`;
}

function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId}`;
}

function validatePayload<T extends object>(
  dtoType: new () => T,
  payload: unknown,
): T {
  if (
    typeof payload !== 'object' ||
    payload === null ||
    Array.isArray(payload)
  ) {
    throw new BadRequestException('Invalid event payload');
  }

  const dto = plainToInstance(dtoType, payload);
  const errors = validateSync(dto, {
    whitelist: true,
    forbidNonWhitelisted: true,
    forbidUnknownValues: true,
  });
  if (errors.length > 0) throw new BadRequestException('Invalid event payload');
  return dto;
}

@WebSocketGateway({
  namespace: '/chat',
  cors: { origin: socketCorsOrigin, credentials: true },
  maxHttpBufferSize: maximumSocketPayloadBytes,
  allowRequest: (
    request: IncomingMessage,
    callback: (error: string | null, allowed: boolean) => void,
  ) => {
    callback(
      null,
      isAllowedOrigin(request.headers.origin, process.env.FRONTEND_URL ?? ''),
    );
  },
})
export class ChatGateway
  implements
    OnGatewayInit<Namespace>,
    OnGatewayConnection<Socket>,
    OnGatewayDisconnect<Socket>,
    OnModuleDestroy
{
  @WebSocketServer()
  private namespace!: Namespace;

  private readonly logger = new Logger(ChatGateway.name);
  private readonly identities = new WeakMap<Socket, ChatIdentity>();
  private readonly expiryTimers = new WeakMap<Socket, NodeJS.Timeout>();
  private unsubscribeRevocations: (() => void) | undefined;

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionService,
    private readonly revocations: SessionRevocationNotifier,
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly rateLimit: ChatRateLimitService,
    private readonly config: ConfigService,
  ) {}

  afterInit(namespace: Namespace): void {
    this.namespace = namespace;
    namespace.use((socket, next) => {
      void this.authenticate(socket).then(
        () => next(),
        (error: unknown) => {
          if (!(error instanceof UnauthorizedException)) {
            this.logger.error('Chat socket authentication failed');
          }
          next(
            new Error(
              error instanceof UnauthorizedException
                ? 'Unauthorized'
                : 'Authentication temporarily unavailable',
            ),
          );
        },
      );
    });

    this.unsubscribeRevocations = this.revocations.subscribe((revocation) => {
      if (revocation.type === 'session') {
        namespace.in(sessionRoom(revocation.sessionId)).disconnectSockets(true);
      } else {
        namespace.in(userRoom(revocation.userId)).disconnectSockets(true);
      }
    });
  }

  async handleConnection(socket: Socket): Promise<void> {
    const identity = this.identities.get(socket);
    if (!identity) {
      socket.disconnect(true);
      return;
    }

    try {
      await Promise.all([
        socket.join(userRoom(identity.userId)),
        socket.join(sessionRoom(identity.sessionId)),
      ]);
    } catch {
      this.logger.error('Chat socket room initialization failed');
      socket.disconnect(true);
      return;
    }
    this.scheduleExpiryDisconnect(socket, identity);
  }

  handleDisconnect(socket: Socket): void {
    const timer = this.expiryTimers.get(socket);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(socket);
    this.identities.delete(socket);
  }

  onModuleDestroy(): void {
    this.unsubscribeRevocations?.();
  }

  @SubscribeMessage('conversation:join')
  async joinConversation(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ): Promise<void> {
    try {
      const identity = await this.assertActive(socket);
      const { conversationId } = validatePayload(ConversationRoomDto, payload);
      await this.rateLimit.checkJoin(identity.userId);
      const membership = await this.prisma.conversationMember.findUnique({
        where: {
          conversationId_userId: {
            conversationId,
            userId: identity.userId,
          },
        },
        select: { id: true },
      });
      if (!membership)
        throw new UnauthorizedException('Conversation not found');

      await socket.join(conversationRoom(conversationId));
      this.ack(ack, { success: true });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('conversation:leave')
  async leaveConversation(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ): Promise<void> {
    try {
      await this.assertActive(socket);
      const { conversationId } = validatePayload(ConversationRoomDto, payload);
      await socket.leave(conversationRoom(conversationId));
      this.ack(ack, { success: true });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('message:send')
  async sendMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ): Promise<void> {
    let result: Awaited<ReturnType<MessagesService['sendMessage']>>;
    let recipients: string[];
    try {
      const identity = await this.assertActive(socket);
      const dto = validatePayload(ChatSendMessageDto, payload);
      await this.rateLimit.checkSend(identity.userId);
      recipients = (
        await this.prisma.conversationMember.findMany({
          where: { conversationId: dto.conversationId },
          select: { userId: true },
        })
      ).map(({ userId }) => userId);
      result = await this.messages.sendMessage(
        dto.conversationId,
        identity.userId,
        dto.clientMessageId,
        dto.content,
      );
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
      return;
    }

    this.ack(ack, { success: true, data: result.message });
    if (!result.created || recipients.length === 0) return;

    const rooms = [...new Set(recipients)].map(userRoom);
    for (const room of rooms) {
      this.namespace.to(room).emit('message:new', result.message);
      this.namespace.to(room).emit('conversation:updated', {
        conversationId: result.message.conversationId,
        lastMessageAt: result.message.createdAt,
        lastSequence: result.message.sequence,
      });
    }
  }

  private async authenticate(socket: Socket): Promise<void> {
    const origin = socket.handshake.headers.origin;
    const frontendUrl = this.config.get<string>('FRONTEND_URL') ?? '';
    if (typeof origin !== 'string' || !isAllowedOrigin(origin, frontendUrl)) {
      throw new UnauthorizedException('Origin not allowed');
    }

    await this.rateLimit.checkConnect(socket.handshake.address);
    const cookieHeader = socket.handshake.headers.cookie;
    if (!cookieHeader) throw new UnauthorizedException('Missing access cookie');

    let token: string | undefined;
    try {
      token = parseCookie(cookieHeader)[ACCESS_COOKIE];
    } catch {
      throw new UnauthorizedException('Invalid access cookie');
    }
    if (!token) throw new UnauthorizedException('Missing access cookie');

    let payload: unknown;
    try {
      payload = this.jwt.verify(token, {
        secret: this.config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException('Invalid access token');
    }

    const expiresAt = this.readExpiry(payload);
    const principal = await this.sessions.authenticate(payload);
    if (expiresAt <= Date.now()) {
      throw new UnauthorizedException('Expired access token');
    }
    this.identities.set(socket, {
      userId: principal.profile.id,
      sessionId: principal.sessionId,
      expiresAt,
      payload,
    });
  }

  private async assertActive(socket: Socket): Promise<ChatIdentity> {
    const identity = this.identities.get(socket);
    if (!identity || identity.expiresAt <= Date.now()) {
      socket.disconnect(true);
      throw new UnauthorizedException('Session expired');
    }
    try {
      await this.sessions.authenticate(identity.payload);
    } catch (error: unknown) {
      socket.disconnect(true);
      if (error instanceof UnauthorizedException) throw error;
      this.logger.error('Chat socket session validation failed');
      throw new HttpException('Chat service temporarily unavailable', 503);
    }
    return identity;
  }

  private readExpiry(payload: unknown): number {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('exp' in payload) ||
      typeof payload.exp !== 'number' ||
      !Number.isSafeInteger(payload.exp)
    ) {
      throw new UnauthorizedException('Invalid access token');
    }
    return payload.exp * 1000;
  }

  private scheduleExpiryDisconnect(socket: Socket, identity: ChatIdentity) {
    if (!socket.connected) return;
    const remaining = identity.expiresAt - Date.now();
    if (remaining <= 0) {
      socket.disconnect(true);
      return;
    }
    const timer = setTimeout(
      () => this.scheduleExpiryDisconnect(socket, identity),
      Math.min(remaining, maximumTimeoutMs),
    );
    timer.unref();
    this.expiryTimers.set(socket, timer);
  }

  private toAckError(error: unknown): ChatAck {
    if (error instanceof ConflictException) {
      const response = error.getResponse();
      if (
        typeof response === 'object' &&
        response !== null &&
        'code' in response &&
        response.code === 'MESSAGE_IDEMPOTENCY_CONFLICT'
      ) {
        return {
          success: false,
          code: 'MESSAGE_IDEMPOTENCY_CONFLICT',
          message: 'Message ID already used with different content',
        };
      }
      return {
        success: false,
        code: 'CONFLICT',
        message: 'Request conflicts with existing data',
      };
    }

    if (error instanceof HttpException) {
      const status = error.getStatus();
      const message = error.getResponse();
      if (status === 404) {
        return {
          success: false,
          code: 'CONVERSATION_NOT_FOUND',
          message: 'Conversation not found',
        };
      }
      if (status === 429) {
        return {
          success: false,
          code: 'RATE_LIMITED',
          message: 'Too many requests. Try again later.',
        };
      }
      if (status === 400) {
        return {
          success: false,
          code: 'INVALID_PAYLOAD',
          message: 'Invalid event payload',
        };
      }
      if (status === 401) {
        return {
          success: false,
          code: 'CONVERSATION_NOT_FOUND',
          message: 'Conversation not found',
        };
      }
      if (status === 503) {
        return {
          success: false,
          code: 'CHAT_UNAVAILABLE',
          message: 'Chat service temporarily unavailable',
        };
      }
      if (typeof message === 'string') {
        return {
          success: false,
          code: 'REQUEST_FAILED',
          message,
        };
      }
    }

    this.logger.error('Chat event failed');
    return {
      success: false,
      code: 'CHAT_UNAVAILABLE',
      message: 'Chat service temporarily unavailable',
    };
  }

  private ack(acknowledge: AckCallback, response: ChatAck): void {
    if (typeof acknowledge === 'function') acknowledge(response);
  }
}
