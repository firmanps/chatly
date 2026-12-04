import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiGoneResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
  ApiUnsupportedMediaTypeResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import {
  ACCESS_COOKIE,
  AuthCookies,
  readAuthCookie,
  REFRESH_COOKIE,
} from './auth-cookies';
import { AuthService } from './auth.service';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { AccessTokenGuard } from './guards/access-token.guard';
import { SessionCsrfGuard } from './guards/session-csrf.guard';
import { AccessPrincipal, SessionService } from './services/session.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

const sessionRequestHeader = {
  name: 'X-CSRF-Protection',
  required: true,
  schema: { type: 'string', example: '1' },
};

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly authCookies: AuthCookies,
    private readonly sessions: SessionService,
  ) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Login with email and password' })
  @ApiOkResponse({
    description: 'Login successful; tokens are set as HttpOnly cookies',
    headers: {
      'Set-Cookie': { description: 'accessToken and refreshToken cookies' },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid request data' })
  @ApiUnauthorizedResponse({ description: 'Invalid email or password' })
  @ApiForbiddenResponse({ description: 'Email is not verified' })
  @ApiUnsupportedMediaTypeResponse({ description: 'Expected application/json' })
  async login(
    @Body() dto: LoginDto,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (!request.is('application/json')) {
      throw new UnsupportedMediaTypeException('Expected application/json');
    }

    const { data, ...result } = await this.authService.login(dto);
    this.authCookies.set(response, data);
    return { ...result, data: { expiresIn: data.expiresIn } };
  }

  @Get('me')
  @UseGuards(AccessTokenGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth(ACCESS_COOKIE)
  @ApiOperation({ summary: 'Get the authenticated user profile' })
  @ApiOkResponse({ description: 'Authenticated user profile' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  me(@Req() request: AuthenticatedRequest) {
    return { success: true, data: request.user.profile };
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionCsrfGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth(REFRESH_COOKIE)
  @ApiHeader(sessionRequestHeader)
  @ApiOperation({ summary: 'Rotate the refresh token and renew both cookies' })
  @ApiOkResponse({ description: 'Session tokens refreshed' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  async refresh(
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    const tokens = await this.sessions.refresh(
      readAuthCookie(request, REFRESH_COOKIE),
    );
    this.authCookies.set(response, tokens);
    return {
      success: true,
      message: 'Session refreshed',
      data: { expiresIn: tokens.expiresIn },
    };
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionCsrfGuard, AccessTokenGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth(ACCESS_COOKIE)
  @ApiHeader(sessionRequestHeader)
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiOkResponse({ description: 'Current session revoked' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  async logout(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const { sessionId, profile } = request.user;
    await this.sessions.revoke(sessionId, profile.id);
    this.authCookies.clear(response);
    return { success: true, message: 'Logged out' };
  }

  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SessionCsrfGuard, AccessTokenGuard)
  @Header('Cache-Control', 'no-store')
  @ApiCookieAuth(ACCESS_COOKIE)
  @ApiHeader(sessionRequestHeader)
  @ApiOperation({ summary: 'Revoke all sessions for the authenticated user' })
  @ApiOkResponse({ description: 'All sessions revoked' })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired session' })
  @ApiForbiddenResponse({ description: 'Missing session request header' })
  async logoutAll(
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.sessions.revokeAll(request.user.profile.id);
    this.authCookies.clear(response);
    return { success: true, message: 'Logged out of all sessions' };
  }

  @Post('register')
  @ApiOperation({ summary: 'Register new user' })
  @ApiCreatedResponse({
    description: 'Registration pending email verification',
  })
  @ApiConflictResponse({
    description: 'Email already registered',
  })
  @ApiBadRequestResponse({
    description: 'Invalid request data',
  })
  @ApiServiceUnavailableResponse({
    description: 'Unable to queue verification email',
  })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('resend-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend verification OTP',
  })
  @ApiOkResponse({
    description: 'Verification email queued successfully',
  })
  @ApiGoneResponse({
    description: 'Registration expired',
  })
  @ApiConflictResponse({
    description: 'OTP already verified',
  })
  @ApiTooManyRequestsResponse({
    description: 'Cooldown or resend limit reached',
  })
  @ApiServiceUnavailableResponse({
    description: 'Unable to queue verification email',
  })
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.authService.resendOtp(dto);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify registration email',
  })
  @ApiOkResponse({
    description: 'Email verification successful',
  })
  @ApiBadRequestResponse({
    description: 'Invalid or expired OTP',
  })
  @ApiGoneResponse({
    description: 'Registration expired',
  })
  @ApiConflictResponse({
    description: 'Email already registered',
  })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto);
  }
}
