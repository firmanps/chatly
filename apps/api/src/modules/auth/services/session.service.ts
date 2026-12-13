import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { isUUID } from 'class-validator';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import type { SessionTokens } from '../auth-cookies';
import { SessionRevocationNotifier } from './session-revocation.notifier';

const secondsPerUnit: Readonly<Record<string, number>> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
};

@Injectable()
export class SessionService {
  private readonly accessSecret: string;
  private readonly refreshSecret: string;
  private readonly accessTtl: number;
  private readonly refreshTtl: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly revocations: SessionRevocationNotifier,
    config: ConfigService,
  ) {
    this.accessSecret = config.getOrThrow<string>('JWT_ACCESS_SECRET');
    this.refreshSecret = config.getOrThrow<string>('JWT_REFRESH_SECRET');
    if (
      Buffer.byteLength(this.accessSecret.trim()) < 32 ||
      Buffer.byteLength(this.refreshSecret.trim()) < 32 ||
      this.accessSecret.trim() === this.refreshSecret.trim()
    ) {
      throw new Error('JWT secrets must be distinct and at least 32 bytes');
    }

    this.accessTtl = this.parseTtl(config.get('JWT_ACCESS_EXPIRES_IN', '15m'));
    this.refreshTtl = this.parseTtl(config.get('JWT_REFRESH_EXPIRES_IN', '7d'));
    if (this.accessTtl >= this.refreshTtl) {
      throw new Error('JWT refresh expiry must be longer than access expiry');
    }
  }

  async create(
    userId: string,
    verifiedPasswordHash?: string,
  ): Promise<SessionTokens> {
    const sessionId = randomUUID();
    const issuedAt = Math.floor(Date.now() / 1000);
    const tokens = this.issueTokens(
      userId,
      sessionId,
      issuedAt,
      issuedAt + this.refreshTtl,
    );

    const data = {
      id: sessionId,
      userId,
      refreshTokenHash: this.hashRefreshToken(tokens.refreshToken),
      expiresAt: tokens.refreshExpiresAt,
    };
    if (verifiedPasswordHash === undefined) {
      await this.prisma.sessions.create({ data, select: { id: true } });
    } else {
      await this.prisma.$transaction(async (tx) => {
        // The shared row lock serializes local session creation with a password reset.
        const users = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM users WHERE id = ${userId}::uuid
            AND password = ${verifiedPasswordHash} AND email_verified_at IS NOT NULL
          FOR SHARE
        `;
        if (!users.length)
          throw new UnauthorizedException('Invalid email or password');
        await tx.sessions.create({ data, select: { id: true } });
      });
    }

    return tokens;
  }

  async authenticate(payload: unknown) {
    const { sessionId, userId } = this.readIdentity(payload, 'access');
    const session = await this.prisma.sessions.findFirst({
      where: this.activeSession(sessionId, userId, new Date()),
      select: {
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            email: true,
            avatar: true,
            emailVerifiedAt: true,
            createdAt: true,
          },
        },
      },
    });
    if (!session) throw new UnauthorizedException('Invalid or expired session');
    return { sessionId, profile: session.user };
  }

  async refresh(refreshToken: string | null): Promise<SessionTokens> {
    if (!refreshToken)
      throw new UnauthorizedException('Invalid or expired session');

    let payload: unknown;
    try {
      payload = this.jwt.verify(refreshToken, {
        secret: this.refreshSecret,
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired session');
    }

    const { sessionId, userId, exp } = this.readIdentity(payload, 'refresh');
    const now = new Date();
    const tokens = this.issueTokens(
      userId,
      sessionId,
      Math.floor(now.getTime() / 1000),
      exp,
    );
    const previousHash = this.hashRefreshToken(refreshToken);
    const nextHash = this.hashRefreshToken(tokens.refreshToken);

    const result = await this.prisma.$transaction(
      async (tx) => {
        const activeSession = this.activeSession(sessionId, userId, now);
        const { count } = await tx.sessions.updateMany({
          where: { ...activeSession, refreshTokenHash: previousHash },
          data: { refreshTokenHash: nextHash },
        });
        if (count === 1) return { rotated: true, revoked: false };

        // A validly signed token for an active session with a different hash was already rotated.
        const deleted = await tx.sessions.deleteMany({
          where: { ...activeSession, refreshTokenHash: { not: previousHash } },
        });
        return { rotated: false, revoked: deleted.count > 0 };
      },
      { isolationLevel: 'ReadCommitted' },
    );
    if (result.revoked) this.revocations.revokeSession(sessionId);
    if (!result.rotated)
      throw new UnauthorizedException('Invalid or expired session');

    return tokens;
  }

  async revoke(sessionId: string, userId: string): Promise<void> {
    const result = await this.prisma.sessions.deleteMany({
      where: { id: sessionId, userId },
    });
    if (result.count > 0) this.revocations.revokeSession(sessionId);
  }

  async revokeAll(userId: string): Promise<void> {
    const result = await this.prisma.sessions.deleteMany({ where: { userId } });
    if (result.count > 0) this.revocations.revokeUser(userId);
  }

  private issueTokens(
    userId: string,
    sessionId: string,
    issuedAt: number,
    refreshExpiresAt: number,
  ): SessionTokens {
    const accessExpiresAt = Math.min(
      issuedAt + this.accessTtl,
      refreshExpiresAt,
    );
    const claims = { sub: userId, sid: sessionId, iat: issuedAt };

    const accessToken = this.jwt.sign(
      { ...claims, type: 'access', exp: accessExpiresAt, jti: randomUUID() },
      { secret: this.accessSecret, algorithm: 'HS256' },
    );
    const refreshToken = this.jwt.sign(
      { ...claims, type: 'refresh', exp: refreshExpiresAt, jti: randomUUID() },
      { secret: this.refreshSecret, algorithm: 'HS256' },
    );

    return {
      accessToken,
      refreshToken,
      expiresIn: accessExpiresAt - issuedAt,
      accessExpiresAt: new Date(accessExpiresAt * 1000),
      refreshExpiresAt: new Date(refreshExpiresAt * 1000),
    };
  }

  private activeSession(sessionId: string, userId: string, now: Date) {
    return {
      id: sessionId,
      userId,
      expiresAt: { gt: now },
      user: { emailVerifiedAt: { not: null } },
    };
  }

  private hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private readIdentity(payload: unknown, type: 'access' | 'refresh') {
    if (
      typeof payload !== 'object' ||
      payload === null ||
      !('type' in payload) ||
      payload.type !== type ||
      !('sub' in payload) ||
      typeof payload.sub !== 'string' ||
      !isUUID(payload.sub) ||
      !('sid' in payload) ||
      typeof payload.sid !== 'string' ||
      !isUUID(payload.sid, '4') ||
      !('exp' in payload) ||
      typeof payload.exp !== 'number' ||
      !Number.isSafeInteger(payload.exp)
    ) {
      throw new UnauthorizedException('Invalid or expired session');
    }
    return { userId: payload.sub, sessionId: payload.sid, exp: payload.exp };
  }

  private parseTtl(value: string): number {
    const parts = /^([1-9]\d*)([smhd])$/.exec(value);
    const ttl = parts && Number(parts[1]) * secondsPerUnit[parts[2]];
    if (ttl === null || !Number.isSafeInteger(ttl) || ttl > 365 * 86400) {
      throw new Error('JWT expiry must be a positive duration at most 365d');
    }
    return ttl;
  }
}

export type AccessPrincipal = Awaited<
  ReturnType<SessionService['authenticate']>
>;
