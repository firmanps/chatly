import {
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
  Patch,
  ParseUUIDPipe,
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
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiHeader,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import { ConversationsService } from './conversations.service';
import { CreateDirectConversationDto } from './dto/create-direct-conversation.dto';
import { ListConversationsDto } from './dto/list-conversations.dto';
import { ConversationStateDto } from './dto/conversation-state.dto';
import { SharedContentDto } from './dto/shared-content.dto';
import { MessageEventsService } from '../messages/message-events.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

const strictValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller('conversations')
@UseGuards(AccessTokenGuard)
@ApiCookieAuth(ACCESS_COOKIE)
export class ConversationsController {
  constructor(
    private readonly conversations: ConversationsService,
    private readonly events: MessageEventsService,
  ) {}

  @Post('direct')
  @UseGuards(SessionCsrfGuard)
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-CSRF-Protection',
    required: true,
    schema: { type: 'string', example: '1' },
  })
  @ApiOperation({ summary: 'Create or retrieve a direct conversation' })
  @ApiCreatedResponse({ description: 'Direct conversation created' })
  @ApiOkResponse({ description: 'Existing direct conversation returned' })
  @ApiBadRequestResponse({
    description:
      'Invalid recipient ID or cannot create a conversation with yourself',
  })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  @ApiNotFoundResponse({
    description: 'Recipient not found or not eligible for conversations',
  })
  @ApiTooManyRequestsResponse({
    description: 'Conversation creation limit reached',
  })
  @ApiServiceUnavailableResponse({
    description: 'Conversation service temporarily unavailable',
  })
  async createDirect(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateDirectConversationDto,
    @Res({ passthrough: true }) response: Response,
  ) {
    const result = await this.conversations.createDirectConversation(
      request.user.profile.id,
      dto.recipientId,
      request.ip,
    );
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return {
      success: true,
      message: 'Conversation ready',
      data: result,
    };
  }

  @Get('direct/:recipientId/shared')
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'List visible photos or links shared with a direct contact',
  })
  async sharedContent(
    @Req() request: AuthenticatedRequest,
    @Param('recipientId', new ParseUUIDPipe()) recipientId: string,
    @Query() dto: SharedContentDto,
  ) {
    return {
      success: true,
      data: await this.conversations.listSharedContent(
        request.user.profile.id,
        recipientId,
        dto,
      ),
    };
  }

  @Get()
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List or search the authenticated user conversations',
  })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    example: 20,
  })
  @ApiQuery({ name: 'cursor', required: false, maxLength: 512 })
  @ApiQuery({ name: 'q', required: false, minLength: 2, maxLength: 100 })
  @ApiOkResponse({
    description:
      'Cursor-paginated conversations and public participant profiles',
  })
  @ApiBadRequestResponse({ description: 'Invalid query or cursor' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  list(
    @Req() request: AuthenticatedRequest,
    @Query() dto: ListConversationsDto,
  ) {
    return this.conversations
      .listConversations(
        request.user.profile.id,
        dto.limit,
        dto.cursor,
        dto.q,
        dto.archived === '1',
      )
      .then((data) => ({ success: true, data }));
  }

  @Patch(':id/state')
  @UseGuards(SessionCsrfGuard)
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary:
      'Archive, restore, or delete a conversation for the current account',
  })
  async updateState(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ConversationStateDto,
  ) {
    const userId = request.user.profile.id;
    if (dto.accountId && dto.accountId.toLowerCase() !== userId) {
      throw new ConflictException(
        'This tab is signed in to a different account. Reload and try again.',
      );
    }
    const data = await this.conversations.updateState(userId, id, dto.action);
    this.events.publish({ name: 'conversation:state', data });
    return { success: true, data };
  }

  @Get('archived/unread-count')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Count archived conversations with unread messages',
  })
  async archivedUnreadCount(@Req() request: AuthenticatedRequest) {
    const data = await this.conversations.getArchivedUnreadCount(
      request.user.profile.id,
    );
    return { success: true, data };
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get a conversation for an active member' })
  @ApiOkResponse({
    description: 'Conversation details and public participants',
  })
  @ApiBadRequestResponse({ description: 'Invalid conversation ID' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiNotFoundResponse({ description: 'Conversation not found' })
  get(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) conversationId: string,
  ) {
    return this.conversations
      .getConversation(request.user.profile.id, conversationId)
      .then((data) => ({ success: true, data }));
  }
}
