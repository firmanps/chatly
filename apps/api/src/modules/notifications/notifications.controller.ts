import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Req,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiPropertyOptional,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import type { Request } from 'express';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import { NotificationsService } from './notifications.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

class ListNotificationsDto {
  @ApiPropertyOptional({ default: 30, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 30;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  before?: string;
}

@Controller('notifications')
@UseGuards(AccessTokenGuard)
@ApiCookieAuth(ACCESS_COOKIE)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List visible in-app notifications' })
  async list(
    @Req() request: AuthenticatedRequest,
    @Query(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    )
    dto: ListNotificationsDto,
  ) {
    const data = await this.notifications.list(
      request.user.profile.id,
      dto.limit,
      dto.before,
    );
    return { success: true, data };
  }

  @Patch(':id/read')
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({ summary: 'Mark a visible notification as read' })
  async markRead(
    @Req() request: AuthenticatedRequest,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    const data = await this.notifications.markRead(request.user.profile.id, id);
    return { success: true, data };
  }
}
