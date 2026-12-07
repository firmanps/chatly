import {
  Body,
  Controller,
  Get,
  Header,
  HttpStatus,
  Param,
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
import { ListMessagesDto } from './dto/list-messages.dto';
import { SendMessageDto } from './dto/send-message.dto';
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
  constructor(private readonly messages: MessagesService) {}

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
    );
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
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
