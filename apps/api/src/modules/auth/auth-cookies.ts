import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';

export const ACCESS_COOKIE = 'accessToken';
export const REFRESH_COOKIE = 'refreshToken';
const REFRESH_PATH = '/auth/refresh';

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date;
  expiresIn: number;
}

export function readAuthCookie(request: Request, name: string): string | null {
  const cookies = request.cookies as Record<string, unknown> | undefined;
  const value = cookies?.[name];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

@Injectable()
export class AuthCookies {
  constructor(private readonly config: ConfigService) {}

  set(response: Response, tokens: SessionTokens): void {
    response.cookie(ACCESS_COOKIE, tokens.accessToken, {
      ...this.options('/'),
      expires: tokens.accessExpiresAt,
    });
    response.cookie(REFRESH_COOKIE, tokens.refreshToken, {
      ...this.options(REFRESH_PATH),
      expires: tokens.refreshExpiresAt,
    });
  }

  clear(response: Response): void {
    response.clearCookie(ACCESS_COOKIE, this.options('/'));
    response.clearCookie(REFRESH_COOKIE, this.options(REFRESH_PATH));
  }

  private options(path: string): CookieOptions {
    return {
      path,
      httpOnly: true,
      sameSite: 'lax',
      secure: this.config.get('NODE_ENV') === 'production',
    };
  }
}
