import { parse as parseCookie } from 'cookie';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Logger,
  NotFoundException,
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
import {
  MessageEventsService,
  type MessageEvent,
} from '../messages/message-events.service';
import {
  ChatDeleteMessageDto,
  ChatEditMessageDto,
  ChatMarkReadDto,
  ChatSendMessageDto,
  ConversationRoomDto,
} from './dto/chat-events.dto';
import { ChatRateLimitService } from './chat-rate-limit.service';
import {
  ChatPresenceService,
  type PresenceView,
} from './chat-presence.service';
import { ChatTypingService } from './chat-typing.service';
import { ChatClusterTypingService } from './chat-cluster-typing.service';
import {
  lockGroup,
  requireActiveMember,
} from '../conversations/conversation-access';
import {
  GroupEventsService,
  type GroupChange,
} from '../conversations/group-events.service';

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
  return `conversation:${conversationId.toLowerCase()}`;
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
  private unsubscribeMessages: (() => void) | undefined;
  private unsubscribeGroups: (() => void) | undefined;
  private readonly clustered: boolean;

  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionService,
    private readonly revocations: SessionRevocationNotifier,
    private readonly prisma: PrismaService,
    private readonly messages: MessagesService,
    private readonly rateLimit: ChatRateLimitService,
    private readonly config: ConfigService,
    private readonly events: MessageEventsService,
    private readonly typing: ChatTypingService,
    private readonly presence: ChatPresenceService,
    private readonly groups: GroupEventsService,
    private readonly clusterTyping: ChatClusterTypingService,
  ) {
    this.clustered = config.get('CHAT_REDIS_ADAPTER_ENABLED') === 'true';
  }

  afterInit(namespace: Namespace): void {
    this.namespace = namespace;
    this.unsubscribeMessages = this.events.subscribe((event) => {
      if (this.clustered) namespace.serverSideEmit('cluster:message', event);
      this.deliverMessage(event);
    });
    this.presence.subscribe((presence) => this.broadcastPresence(presence));
    this.unsubscribeGroups = this.groups.subscribe(async (change) => {
      if (this.clustered) namespace.serverSideEmit('cluster:group', change);
      await this.deliverGroupChange(change);
    });
    if (this.clustered) {
      namespace.on('cluster:message', (event: MessageEvent) =>
        this.deliverMessage(event),
      );
      namespace.on('cluster:group', (change: GroupChange) => {
        void this.deliverGroupChange(change);
      });
      namespace.on(
        'cluster:typing',
        (conversationId: string, userId: string, active: boolean) => {
          void this.deliverTyping(conversationId, userId, active);
        },
      );
    }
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
    if (socket.connected) this.presence.connect(identity.userId, socket.id);
  }

  handleDisconnect(socket: Socket): void {
    const identity = this.identities.get(socket);
    if (identity) this.presence.disconnect(identity.userId, socket.id);
    this.typing.disconnect(socket.id, this.publishTyping);
    const timer = this.expiryTimers.get(socket);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(socket);
    this.identities.delete(socket);
  }

  onModuleDestroy(): void {
    this.unsubscribeRevocations?.();
    this.unsubscribeMessages?.();
    this.unsubscribeGroups?.();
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
      await this.prisma.$transaction(async (transaction) => {
        await lockGroup(transaction, conversationId, 'read');
        await requireActiveMember(transaction, conversationId, identity.userId);
        if (!socket.connected)
          throw new UnauthorizedException('Session disconnected');
        await socket.join(conversationRoom(conversationId));
      });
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
      const identity = await this.assertActive(socket);
      const { conversationId } = validatePayload(ConversationRoomDto, payload);
      await socket.leave(conversationRoom(conversationId));
      this.typing.stop(
        socket.id,
        conversationId.toLowerCase(),
        identity.userId,
        this.publishTyping,
      );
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
    try {
      const identity = await this.assertActive(socket);
      const dto = validatePayload(ChatSendMessageDto, payload);
      await this.rateLimit.checkSend(identity.userId);
      const result = await this.messages.sendMessage(
        dto.conversationId,
        identity.userId,
        dto.clientMessageId,
        dto.content,
        dto.replyToId,
      );
      this.ack(ack, { success: true, data: result.message });
      if (result.created)
        this.events.publish({ name: 'message:new', data: result.message });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('message:edit')
  async editMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    try {
      const identity = await this.assertActive(socket);
      const dto = validatePayload(ChatEditMessageDto, payload);
      await this.rateLimit.checkSend(identity.userId);
      const result = await this.messages.mutateMessage(
        dto.conversationId,
        identity.userId,
        dto.messageId,
        dto,
      );
      this.ack(ack, { success: true, data: result.message });
      if (result.changed)
        this.events.publish({ name: 'message:updated', data: result.message });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('message:delete')
  async deleteMessage(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    try {
      const identity = await this.assertActive(socket);
      const dto = validatePayload(ChatDeleteMessageDto, payload);
      await this.rateLimit.checkSend(identity.userId);
      const result = await this.messages.mutateMessage(
        dto.conversationId,
        identity.userId,
        dto.messageId,
        { delete: true },
      );
      this.ack(ack, { success: true, data: result.message });
      if (result.changed)
        this.events.publish({ name: 'message:deleted', data: result.message });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('message:mark-read')
  async markRead(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    try {
      const identity = await this.assertActive(socket);
      const dto = validatePayload(ChatMarkReadDto, payload);
      await this.rateLimit.checkJoin(identity.userId);
      const result = await this.messages.markRead(
        dto.conversationId,
        identity.userId,
        dto.sequence,
      );
      this.ack(ack, { success: true, data: result.data });
      if (result.changed)
        this.events.publish({ name: 'message:read', data: result.data });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  @SubscribeMessage('typing:start')
  startTyping(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    return this.updateTyping(socket, payload, ack, true);
  }

  @SubscribeMessage('typing:stop')
  stopTyping(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    return this.updateTyping(socket, payload, ack, false);
  }

  @SubscribeMessage('presence:get')
  async getPresence(
    @ConnectedSocket() socket: Socket,
    @MessageBody() payload: unknown,
    @Ack() ack: AckCallback,
  ) {
    try {
      const identity = await this.assertActive(socket);
      const { conversationId } = validatePayload(ConversationRoomDto, payload);
      await this.rateLimit.checkJoin(identity.userId);
      const peer = await this.prisma.conversationMember.findFirst({
        where: {
          conversationId,
          userId: { not: identity.userId },
          conversation: {
            type: 'DIRECT',
            members: { some: { userId: identity.userId } },
          },
        },
        select: { userId: true },
      });
      if (!peer) throw new NotFoundException('Conversation not found');
      this.ack(ack, {
        success: true,
        data: await this.presence.snapshot(peer.userId),
      });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  private async updateTyping(
    socket: Socket,
    payload: unknown,
    ack: AckCallback,
    active: boolean,
  ) {
    try {
      const { userId } = await this.assertActive(socket);
      const { conversationId } = validatePayload(ConversationRoomDto, payload);
      const id = conversationId.toLowerCase();
      await this.rateLimit.checkTyping(userId);
      await this.prisma.$transaction(async (transaction) => {
        await lockGroup(transaction, id, 'read');
        await requireActiveMember(transaction, id, userId);
        if (!socket.rooms.has(conversationRoom(id)))
          throw new NotFoundException('Conversation not found');
        if (active)
          this.typing.start(socket.id, id, userId, this.publishTyping, true);
        else this.typing.stop(socket.id, id, userId, this.publishTyping);
      });
      this.ack(ack, { success: true });
    } catch (error: unknown) {
      this.ack(ack, this.toAckError(error));
    }
  }

  private readonly publishTyping = (
    conversationId: string,
    userId: string,
    isTyping: boolean,
  ) => {
    void this.relayTyping(conversationId, userId, isTyping).catch(() =>
      this.logger.warn('Chat typing broadcast failed'),
    );
  };

  private async relayTyping(
    conversationId: string,
    userId: string,
    active: boolean,
  ) {
    if (this.clustered) {
      if (
        !(await this.clusterTyping.transition(conversationId, userId, active))
      )
        return;
      this.namespace.serverSideEmit(
        'cluster:typing',
        conversationId,
        userId,
        active,
      );
    }
    await this.deliverTyping(conversationId, userId, active);
  }

  private async deliverTyping(
    conversationId: string,
    userId: string,
    active: boolean,
  ) {
    try {
      await this.broadcastTyping(conversationId, userId, active);
    } catch {
      this.logger.warn('Chat typing broadcast failed');
    }
  }

  private deliverMessage(event: MessageEvent): void {
    void this.broadcastMessageEvent(event).catch(() =>
      this.logger.warn('Chat message broadcast failed'),
    );
  }

  private async deliverGroupChange(change: GroupChange): Promise<void> {
    try {
      await this.applyGroupChange(change);
    } catch {
      this.logger.warn('Group change broadcast failed');
    }
  }

  private async broadcastTyping(
    conversationId: string,
    userId: string,
    isTyping: boolean,
  ) {
    await this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const members = await transaction.conversationMember.findMany({
        where: { conversationId, leftAt: null },
        select: { userId: true },
      });
      if (isTyping && !members.some((member) => member.userId === userId))
        return;
      const peerRooms = members
        .filter((member) => member.userId !== userId)
        .map((member) => userRoom(member.userId));
      if (peerRooms.length)
        this.namespace.local
          .to(peerRooms)
          .emit('typing:updated', { conversationId, userId, isTyping });
    });
  }

  private async applyGroupChange({
    conversationId,
    revokedUserId,
  }: GroupChange) {
    if (revokedUserId) {
      const room = userRoom(revokedUserId);
      this.namespace.local
        .in(room)
        .socketsLeave(conversationRoom(conversationId));
      for (const socketId of this.namespace.adapter.rooms.get(room) ?? []) {
        this.typing.stop(
          socketId,
          conversationId,
          revokedUserId,
          this.publishTyping,
        );
      }
      this.namespace.local
        .to(room)
        .emit('group:membership-revoked', { conversationId });
    }
    await this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const members = await transaction.conversationMember.findMany({
        where: { conversationId, leftAt: null },
        select: { userId: true },
      });
      if (members.length)
        this.namespace.local
          .to(members.map(({ userId }) => userRoom(userId)))
          .emit('group:updated', { conversationId });
    });
  }

  private async broadcastMessageEvent({
    name,
    data,
  }: MessageEvent): Promise<void> {
    const { conversationId } = data;
    if (name === 'conversation:state') {
      this.namespace.local.to(userRoom(data.userId)).emit(name, data);
      return;
    }
    if (name === 'message:hidden' && 'messageId' in data) {
      this.namespace.local.to(userRoom(data.userId)).emit(name, data);
      return;
    }
    if (!('sequence' in data)) return;
    await this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const sequence = BigInt(data.sequence);
      const members = await transaction.conversationMember.findMany({
        where: {
          conversationId,
          leftAt: null,
          joinedAfterSequence: { lt: sequence },
          OR: [
            { clearedThroughSequence: null },
            { clearedThroughSequence: { lt: sequence } },
          ],
        },
        select: {
          userId: true,
          joinedAfterSequence: true,
          clearedThroughSequence: true,
        },
      });
      if (
        'userId' in data &&
        !members.some(({ userId }) => userId === data.userId)
      )
        return;
      const reply =
        'replyToId' in data && data.replyToId
          ? await transaction.message.findUnique({
              where: { id: data.replyToId },
              select: {
                sequence: true,
                deletedAt: true,
                hiddenBy: { select: { userId: true } },
              },
            })
          : null;
      const hiddenFor =
        'id' in data
          ? await transaction.hiddenMessage.findMany({
              where: { messageId: data.id },
              select: { userId: true },
            })
          : [];
      const hiddenUsers = new Set(hiddenFor.map(({ userId }) => userId));
      const hiddenReplies = new Set(
        reply?.hiddenBy.map(({ userId }) => userId),
      );
      for (const member of members) {
        if (hiddenUsers.has(member.userId)) continue;
        const target = this.namespace.local.to(userRoom(member.userId));
        const payload =
          reply && 'replyTo' in data && data.replyTo
            ? reply.sequence <= member.joinedAfterSequence ||
              (member.clearedThroughSequence != null &&
                reply.sequence <= member.clearedThroughSequence) ||
              hiddenReplies.has(member.userId)
              ? { ...data, replyTo: null, replyToId: null }
              : {
                  ...data,
                  replyTo: { ...data.replyTo, deletedAt: reply.deletedAt },
                }
            : data;
        target.emit(name, payload);
        if (name === 'message:new' && 'createdAt' in data) {
          target.emit('conversation:updated', {
            conversationId,
            lastMessageAt: data.createdAt,
            lastSequence: data.sequence,
          });
        }
      }
    });
  }

  private async broadcastPresence(presence: PresenceView): Promise<void> {
    const peers = await this.prisma.conversationMember.findMany({
      where: {
        userId: { not: presence.userId },
        conversation: {
          type: 'DIRECT',
          members: { some: { userId: presence.userId } },
        },
      },
      distinct: ['userId'],
      select: { userId: true },
    });
    if (peers.length) {
      this.namespace
        .to(peers.map(({ userId }) => userRoom(userId)))
        .emit('presence:updated', presence);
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
