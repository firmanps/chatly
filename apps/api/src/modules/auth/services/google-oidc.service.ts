import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';

@Injectable()
export class GoogleOidcService {
  private readonly client?: OAuth2Client;
  private readonly clientId?: string;

  constructor(config: ConfigService) {
    const id = config.get<string>('GOOGLE_CLIENT_ID')?.trim();
    const secret = config.get<string>('GOOGLE_CLIENT_SECRET')?.trim();
    const callback = config.get<string>('GOOGLE_CALLBACK_URL')?.trim();
    if (!id && !secret && !callback) return;
    if (!id || !secret || !callback) {
      throw new Error('Configure all three Google OAuth settings together');
    }
    const url = new URL(callback);
    const localHttp =
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
      config.get('NODE_ENV') !== 'production';
    if (
      (url.protocol !== 'https:' && !localHttp) ||
      !['/auth/google/callback', '/api/auth/google/callback'].includes(
        url.pathname,
      ) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      throw new Error('Invalid GOOGLE_CALLBACK_URL');
    }
    this.clientId = id;
    this.client = new OAuth2Client(id, secret, callback);
  }

  authorizationUrl(state: string, nonce: string, challenge: string): string {
    return this.getClient().generateAuthUrl({
      scope: ['openid', 'email', 'profile'],
      state,
      nonce,
      code_challenge: challenge,
      code_challenge_method: CodeChallengeMethod.S256,
      prompt: 'select_account',
    });
  }

  async identity(code: string, verifier: string, nonce: string) {
    const client = this.getClient();
    const profile = await (async () => {
      try {
        const { tokens } = await client.getToken({
          code,
          codeVerifier: verifier,
        });
        if (!tokens.id_token) return;
        const ticket = await client.verifyIdToken({
          idToken: tokens.id_token,
          audience: this.clientId,
        });
        return ticket.getPayload();
      } catch {
        // Provider errors can contain the code, credentials, or tokens.
        throw new UnauthorizedException(
          'Google identity could not be verified',
        );
      }
    })();
    const email = profile?.email?.trim().toLowerCase();
    if (
      !profile?.sub ||
      !email ||
      email.length > 254 ||
      profile.email_verified !== true ||
      !('nonce' in profile) ||
      profile.nonce !== nonce
    ) {
      throw new UnauthorizedException('Google identity could not be verified');
    }
    return {
      sub: profile.sub,
      email,
      name: Array.from(
        profile.name?.trim() || email.split('@')[0] || 'Google user',
      )
        .slice(0, 50)
        .join(''),
      avatar: profile.picture,
      authoritativeEmail: email.endsWith('@gmail.com') || Boolean(profile.hd),
    };
  }

  private getClient(): OAuth2Client {
    if (!this.client)
      throw new ServiceUnavailableException('Google login unavailable');
    return this.client;
  }
}
