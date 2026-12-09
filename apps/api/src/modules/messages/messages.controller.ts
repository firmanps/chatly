import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpStatus,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import { ListMessagesDto, SearchMessagesDto } from './dto/list-messages.dto';
import { EditMessageDto, SendMessageDto } from './dto/send-message.dto';
import { MarkReadDto } from './dto/mark-read.dto';
import { MessageEventsService } from './message-events.service';
import { RedisRateLimitService } from '../../infrastructure/redis/redis-rate-limit.service';
import { MessagesService } from './messages.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

const strictValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller('conversations/:conversationId/messages')
@UseGuards(AccessTokenGuard)
@UsePipes(strictValidation)
@ApiCookieAuth(ACCESS_COOKIE)
export class MessagesController {
  constructor(
    private readonly messages: MessagesService,
    private readonly events: MessageEventsService,
    private readonly rateLimit: RedisRateLimitService,
  ) {}

  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Search visible text messages by literal substring',
  })
  async search(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Query() dto: SearchMessagesDto,
  ) {
    await this.rateLimit.consume(
      [`messages:search:${request.user.profile.id}`],
      [60],
      60,
      'Search temporarily unavailable',
    );
    const data = await this.messages.listMessages(
      conversationId,
      request.user.profile.id,
      dto.limit,
      dto.before,
      undefined,
      dto.q,
    );
    return { success: true, data };
  }

  @Post()
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-CSRF-Protection',
    required: true,
    schema: { type: 'string', example: '1' },
  })
  @ApiOperation({ summary: 'Send a text message to a conversation' })
  @ApiCreatedResponse({ description: 'Message created' })
  @ApiOkResponse({ description: 'Idempotent retry returned' })
  @ApiBadRequestResponse({ description: 'Invalid message input' })
  @ApiConflictResponse({ description: 'Message ID used with other content' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  @ApiNotFoundResponse({ description: 'Conversation not found' })
  async send(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: SendMessageDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.messages.sendMessage(
      conversationId,
      request.user.profile.id,
      dto.clientMessageId,
      dto.content,
      dto.replyToId,
    );
    if (result.created)
      this.events.publish({ name: 'message:new', data: result.message });
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return { success: true, data: result.message };
  }

  @Patch(':messageId')
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({ summary: 'Edit your text message' })
  async edit(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
    @Body() dto: EditMessageDto,
  ) {
    const result = await this.messages.mutateMessage(
      conversationId,
      request.user.profile.id,
      messageId,
      dto,
    );
    if (result.changed)
      this.events.publish({ name: 'message:updated', data: result.message });
    return { success: true, data: result.message };
  }

  @Delete(':messageId/me')
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({ summary: 'Hide a message for the authenticated account' })
  async hideForMe(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
  ) {
    const result = await this.messages.hideMessage(
      conversationId,
      request.user.profile.id,
      messageId,
    );
    if (result.changed)
      this.events.publish({ name: 'message:hidden', data: result.data });
    return { success: true, data: result.data };
  }

  @Delete(':messageId')
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({ summary: 'Delete your message and return its tombstone' })
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Param('messageId', new ParseUUIDPipe()) messageId: string,
  ) {
    const result = await this.messages.mutateMessage(
      conversationId,
      request.user.profile.id,
      messageId,
      { delete: true },
    );
    if (result.changed)
      this.events.publish({ name: 'message:deleted', data: result.message });
    return { success: true, data: result.message };
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Read message history or catch up by conversation sequence',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 100,
    example: 30,
  })
  @ApiQuery({
    name: 'before',
    required: false,
    type: String,
    description: 'Exclusive cursor for older messages',
  })
  @ApiQuery({
    name: 'afterSequence',
    required: false,
    type: String,
    description: 'Exclusive cursor for catch-up messages',
  })
  @ApiOkResponse({
    description: 'Sequence-paginated messages; sequence values are strings',
  })
  @ApiBadRequestResponse({
    description: 'Invalid cursor, limit, or mutually exclusive cursors',
  })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiNotFoundResponse({ description: 'Conversation not found' })
  async list(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Query() dto: ListMessagesDto,
  ) {
    const data = await this.messages.listMessages(
      conversationId,
      request.user.profile.id,
      dto.limit,
      dto.before,
      dto.afterSequence,
    );
    return { success: true, data };
  }
}

@Controller('conversations/:conversationId/read')
@UseGuards(AccessTokenGuard, SessionCsrfGuard)
@UsePipes(strictValidation)
@ApiCookieAuth(ACCESS_COOKIE)
export class MessageReadsController {
  constructor(
    private readonly messages: MessagesService,
    private readonly events: MessageEventsService,
  ) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({ summary: 'Advance your read pointer in the conversation' })
  async markRead(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: MarkReadDto,
  ) {
    const result = await this.messages.markRead(
      conversationId,
      request.user.profile.id,
      dto.sequence,
    );
    if (result.changed)
      this.events.publish({ name: 'message:read', data: result.data });
    return { success: true, data: result.data };
  }
}
