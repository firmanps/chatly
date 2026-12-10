import {
  ConflictException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { GoogleOidcService } from './google-oidc.service';
import { SessionService } from './session.service';
import { generatedUsername } from '../../../common/username';

export const GOOGLE_FLOW_TTL = 300;
const randomToken = () => randomBytes(32).toString('base64url');
const hash = (value: string) =>
  createHash('sha256').update(value).digest('base64url');

interface Flow {
  nonce: string;
  verifier: string;
  link?: { userId: string; sessionId: string; accessHash: string };
}

type GoogleIdentity = Awaited<ReturnType<GoogleOidcService['identity']>>;

@Injectable()
export class GoogleAuthService {
  constructor(
    private readonly oidc: GoogleOidcService,
    private readonly redis: RedisService,
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
  ) {}

  async linkStatus(userId: string) {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        password: true,
        oauthAccounts: {
          where: { provider: 'GOOGLE' },
          select: { id: true },
          take: 1,
        },
      },
    });
    return {
      linked: user.oauthAccounts.length > 0,
      hasPassword: Boolean(user.password),
    };
  }

  async start(link?: {
    userId: string;
    sessionId: string;
    accessToken: string;
  }) {
    const state = randomToken();
    const browser = randomToken();
    const flow: Flow = { nonce: randomToken(), verifier: randomToken() };
    if (link) {
      flow.link = {
        userId: link.userId,
        sessionId: link.sessionId,
        accessHash: hash(link.accessToken),
      };
    }
    const url = this.oidc.authorizationUrl(
      state,
      flow.nonce,
      hash(flow.verifier),
    );
    await this.redis.set(
      this.key(state, browser),
      JSON.stringify(flow),
      GOOGLE_FLOW_TTL,
    );
    return { url, browser };
  }

  async complete(
    state: unknown,
    browser: string | null,
    code: unknown,
    error: unknown,
    access: string | null,
  ) {
    if (
      typeof state !== 'string' ||
      !/^[\w-]{43}$/.test(state) ||
      !browser ||
      !/^[\w-]{43}$/.test(browser)
    ) {
      throw new UnauthorizedException('Invalid or expired Google login');
    }
    const raw = await this.redis.getClient().getdel(this.key(state, browser));
    if (!raw)
      throw new UnauthorizedException('Invalid or expired Google login');
    const flow = JSON.parse(raw) as Flow;
    if (
      error !== undefined ||
      typeof code !== 'string' ||
      !code ||
      code.length > 4096
    ) {
      throw new UnauthorizedException('Google login was not completed');
    }
    if (flow.link && (!access || hash(access) !== flow.link.accessHash)) {
      throw new UnauthorizedException('Sign in again before linking Google');
    }
    const identity = await this.oidc.identity(code, flow.verifier, flow.nonce);
    if (flow.link) {
      await this.link(identity, flow.link);
      return null;
    }
    return this.sessions.create(await this.findOrCreate(identity));
  }

  private async findOrCreate(identity: GoogleIdentity): Promise<string> {
    const key = this.accountKey(identity.sub);
    const linked = await this.prisma.oAuthAccounts.findUnique({
      where: key,
      select: { userId: true },
    });
    if (linked) return linked.userId;
    if (
      await this.prisma.user.findUnique({
        where: { email: identity.email },
        select: { id: true },
      })
    ) {
      throw new ConflictException(
        'Sign in to the existing account to link Google',
      );
    }
    if (!identity.authoritativeEmail) {
      throw new ForbiddenException(
        'Verify this email with a local account before linking Google',
      );
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const user = await this.prisma.user.create({
          data: {
            email: identity.email,
            name: identity.name,
            username: generatedUsername(),
            avatar: identity.avatar,
            emailVerifiedAt: new Date(),
            oauthAccounts: {
              create: { provider: 'GOOGLE', providerAccountId: identity.sub },
            },
          },
          select: { id: true },
        });
        return user.id;
      } catch (error) {
        this.assertUniqueConflict(error);
        const winner = await this.prisma.oAuthAccounts.findUnique({
          where: key,
          select: { userId: true },
        });
        if (winner) return winner.userId;
        if (
          await this.prisma.user.findUnique({
            where: { email: identity.email },
            select: { id: true },
          })
        ) {
          throw new ConflictException(
            'Sign in to the existing account to link Google',
          );
        }
      }
    }
    throw new ServiceUnavailableException(
      'Unable to create Google account. Try again',
    );
  }

  private async link(
    identity: GoogleIdentity,
    link: NonNullable<Flow['link']>,
  ) {
    try {
      await this.prisma.$transaction(async (tx) => {
        const session = await tx.sessions.findFirst({
          where: {
            id: link.sessionId,
            userId: link.userId,
            expiresAt: { gt: new Date() },
            user: { emailVerifiedAt: { not: null } },
          },
          select: { user: { select: { email: true } } },
        });
        if (!session)
          throw new UnauthorizedException(
            'Sign in again before linking Google',
          );
        if (session.user.email !== identity.email) {
          throw new ForbiddenException(
            'Google email must match your local account',
          );
        }
        await tx.oAuthAccounts.create({
          data: {
            userId: link.userId,
            provider: 'GOOGLE',
            providerAccountId: identity.sub,
          },
        });
      });
    } catch (error) {
      this.assertUniqueConflict(error);
      const linked = await this.prisma.oAuthAccounts.findUnique({
        where: this.accountKey(identity.sub),
        select: { userId: true },
      });
      if (linked?.userId !== link.userId) {
        throw new ConflictException('A Google account is already linked');
      }
    }
  }

  private accountKey(sub: string) {
    return {
      provider_providerAccountId: {
        provider: 'GOOGLE' as const,
        providerAccountId: sub,
      },
    };
  }

  private assertUniqueConflict(error: unknown) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== 'P2002'
    ) {
      throw error;
    }
  }

  private key(state: string, browser: string) {
    return `auth:google:${hash(`${state}:${browser}`)}`;
  }
}
