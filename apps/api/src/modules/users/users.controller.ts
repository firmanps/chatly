import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  ParseUUIDPipe,
  Query,
  Req,
  UseGuards,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiCookieAuth,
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
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { SearchUsersDto } from './dto/search-users.dto';
import { UsersService } from './users.service';
import type { Request } from 'express';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

const strictValidation = new ValidationPipe({
  transform: true,
  whitelist: true,
  forbidNonWhitelisted: true,
});

@Controller('users')
@UseGuards(AccessTokenGuard)
@ApiCookieAuth(ACCESS_COOKIE)
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Patch('me')
  @UseGuards(SessionCsrfGuard)
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({
    name: 'X-CSRF-Protection',
    required: true,
    schema: { type: 'string', example: '1' },
  })
  @ApiOperation({ summary: 'Update the authenticated user profile' })
  @ApiOkResponse({ description: 'Profile updated; only the name is returned' })
  @ApiBadRequestResponse({ description: 'Invalid profile data' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  updateProfile(
    @Req() request: AuthenticatedRequest,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.users
      .updateProfile(request.user.profile.id, dto)
      .then((data) => ({ success: true, data }));
  }

  @Get('search')
  @UsePipes(strictValidation)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Search verified users by username prefix' })
  @ApiQuery({ name: 'q', required: true, minLength: 2, maxLength: 50 })
  @ApiQuery({
    name: 'limit',
    required: false,
    type: Number,
    minimum: 1,
    maximum: 50,
    example: 20,
  })
  @ApiQuery({ name: 'cursor', required: false, maxLength: 512 })
  @ApiOkResponse({
    description: 'Paginated public profiles; excludes the current user',
  })
  @ApiBadRequestResponse({ description: 'Invalid query or cursor' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiTooManyRequestsResponse({ description: 'Search limit reached' })
  @ApiServiceUnavailableResponse({
    description: 'User search temporarily unavailable',
  })
  search(@Req() request: AuthenticatedRequest, @Query() dto: SearchUsersDto) {
    return this.users
      .search(request.user.profile.id, dto.q, dto.limit, dto.cursor, request.ip)
      .then((data) => ({ success: true, data }));
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get a verified user public profile' })
  @ApiOkResponse({ description: 'Public profile without email or secrets' })
  @ApiBadRequestResponse({ description: 'Invalid user ID' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiNotFoundResponse({ description: 'User not found' })
  getPublicProfile(@Param('id', new ParseUUIDPipe()) userId: string) {
    return this.users
      .findPublicProfile(userId)
      .then((data) => ({ success: true, data }));
  }
}
