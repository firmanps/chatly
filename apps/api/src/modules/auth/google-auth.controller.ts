import {
  Body,
  Controller,
  Get,
  Header,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import type { CookieOptions, Request, Response } from 'express';
import { ACCESS_COOKIE, AuthCookies, readAuthCookie } from './auth-cookies';
import { AuthService } from './auth.service';
import { LinkGoogleDto } from './dto/link-google.dto';
import { AccessTokenGuard } from './guards/access-token.guard';
import { SessionCsrfGuard } from './guards/session-csrf.guard';
import { AuthRateLimitService } from './services/auth-rate-limit.service';
import {
  GOOGLE_FLOW_TTL,
  GoogleAuthService,
} from './services/google-auth.service';
import type { AccessPrincipal } from './services/session.service';

@Controller('auth/google')
export class GoogleAuthController {
  private readonly cookieName: string;
  private readonly cookieOptions: CookieOptions;
  private readonly destination: string;

  constructor(
    private readonly google: GoogleAuthService,
    private readonly auth: AuthService,
    private readonly cookies: AuthCookies,
    private readonly rateLimit: AuthRateLimitService,
    private readonly config: ConfigService,
  ) {
    const secure = config.get('NODE_ENV') === 'production';
    this.cookieName = secure ? '__Host-googleFlow' : 'googleFlow';
    this.cookieOptions = { httpOnly: true, sameSite: 'lax', secure, path: '/' };
    const frontendUrl = config.get<string>('FRONTEND_URL');
    this.destination = frontendUrl
      ? new URL('/chats', frontendUrl).href
      : '/auth/me';
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Start Google login in the browser' })
  @ApiResponse({ status: 302, description: 'Redirect to Google' })
  @ApiResponse({
    status: 429,
    description: 'Google login request limit reached',
  })
  async login(@Req() request: Request, @Res() response: Response) {
    await this.rateLimit.checkGoogleStart(request.ip);
    const { url, browser } = await this.google.start();
    this.setFlowCookie(response, browser);
    response.redirect(url);
  }

  @Post('link')
  @Header('Cache-Control', 'no-store')
  @UseGuards(SessionCsrfGuard, AccessTokenGuard)
  @ApiCookieAuth(ACCESS_COOKIE)
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiOperation({
    summary: 'Confirm local password and obtain a Google linking URL',
  })
  @ApiResponse({ status: 429, description: 'Linking attempt limit reached' })
  async link(
    @Body() dto: LinkGoogleDto,
    @Req() request: Request & { user: AccessPrincipal },
    @Res({ passthrough: true }) response: Response,
  ) {
    const { profile, sessionId } = request.user;
    await this.rateLimit.check('link', request.ip, profile.email);
    const accessToken = readAuthCookie(request, ACCESS_COOKIE);
    const userId = await this.auth.verifyLocalCredentials({
      email: profile.email,
      password: dto.password,
    });
    if (!accessToken || userId !== profile.id) {
      throw new UnauthorizedException('Sign in again before linking Google');
    }
    const { url, browser } = await this.google.start({
      userId,
      sessionId,
      accessToken,
    });
    this.setFlowCookie(response, browser);
    return { success: true, data: { authorizationUrl: url } };
  }

  @Get('status')
  @UseGuards(AccessTokenGuard)
  @ApiCookieAuth(ACCESS_COOKIE)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Read the current account Google linking status' })
  async status(@Req() request: Request & { user: AccessPrincipal }) {
    return {
      success: true,
      data: await this.google.linkStatus(request.user.profile.id),
    };
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @Header('Referrer-Policy', 'no-referrer')
  @ApiOperation({ summary: 'Complete Google login or linking' })
  @ApiResponse({
    status: 302,
    description: 'Flow completed; login sets session cookies',
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid, expired, or interrupted Google flow',
  })
  @ApiResponse({
    status: 403,
    description: 'Google email does not meet verification requirements',
  })
  @ApiResponse({
    status: 409,
    description: 'Account conflict requires explicit linking',
  })
  async callback(@Req() request: Request, @Res() response: Response) {
    const tokens = await this.google.complete(
      request.query.state,
      readAuthCookie(request, this.cookieName),
      request.query.code,
      request.query.error,
      readAuthCookie(request, ACCESS_COOKIE),
    );
    response.clearCookie(this.cookieName, this.cookieOptions);
    if (tokens) {
      this.cookies.set(response, tokens);
      response.redirect(this.destination);
      return;
    }
    const frontendUrl = this.config.get<string>('FRONTEND_URL');
    response.redirect(
      frontendUrl ? new URL('/profile', frontendUrl).href : '/profile',
    );
  }

  private setFlowCookie(response: Response, browser: string) {
    response.cookie(this.cookieName, browser, {
      ...this.cookieOptions,
      maxAge: GOOGLE_FLOW_TTL * 1000,
    });
  }
}
