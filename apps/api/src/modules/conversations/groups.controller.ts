import {
  Body,
  Controller,
  Delete,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseInterceptors,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiConflictResponse,
  ApiBody,
  ApiCookieAuth,
  ApiConsumes,
  ApiHeader,
  ApiOperation,
} from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { avatarMaxBytes } from '../../infrastructure/storage/image-storage.service';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import {
  CreateGroupDto,
  GroupRoleDto,
  GroupUserDto,
  RenameGroupDto,
} from './dto/group-conversation.dto';
import { GroupsService } from './groups.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

@Controller('conversations')
@UseGuards(AccessTokenGuard, SessionCsrfGuard)
@UsePipes(
  new ValidationPipe({
    transform: true,
    whitelist: true,
    forbidNonWhitelisted: true,
  }),
)
@ApiCookieAuth(ACCESS_COOKIE)
@ApiHeader({
  name: 'X-CSRF-Protection',
  required: true,
  schema: { type: 'string', example: '1' },
})
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Post('group')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create a group conversation' })
  async create(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateGroupDto,
  ) {
    const data = await this.groups.create(
      request.user.profile.id,
      dto.name,
      dto.memberIds,
      request.ip,
    );
    return { success: true, data };
  }

  @Patch(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Rename a group conversation' })
  async rename(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RenameGroupDto,
  ) {
    const data = await this.groups.change(id, request.user.profile.id, {
      kind: 'rename',
      name: dto.name,
    });
    return { success: true, data };
  }

  @Patch(':id/avatar')
  @Header('Cache-Control', 'no-store')
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: avatarMaxBytes, files: 1, fields: 0 },
    }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({ summary: 'Replace a group avatar as an admin' })
  async updateAvatar(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const data = await this.groups.changeAvatar(
      id,
      request.user.profile.id,
      file,
    );
    return { success: true, data };
  }

  @Post(':id/members')
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Add or reinstate an eligible group member' })
  async add(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GroupUserDto,
  ) {
    const data = await this.groups.change(id, request.user.profile.id, {
      kind: 'add',
      userId: dto.userId,
    });
    return { success: true, data };
  }

  @Delete(':id/members/:userId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Remove a group member and revoke their access' })
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
  ) {
    const data = await this.groups.change(id, request.user.profile.id, {
      kind: 'remove',
      userId,
    });
    return { success: true, data };
  }

  @Patch(':id/members/:userId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Promote or demote a group admin' })
  @ApiConflictResponse({
    description: 'The group must have at least one admin',
  })
  async setRole(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('userId', new ParseUUIDPipe()) userId: string,
    @Body() dto: GroupRoleDto,
  ) {
    const data = await this.groups.change(id, request.user.profile.id, {
      kind: 'role',
      userId,
      role: dto.role,
    });
    return { success: true, data };
  }

  @Post(':id/leave')
  @Header('Cache-Control', 'no-store')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Leave a group and promote a remaining member if needed',
  })
  async leave(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const data = await this.groups.change(id, request.user.profile.id, {
      kind: 'leave',
    });
    return { success: true, data };
  }
}
