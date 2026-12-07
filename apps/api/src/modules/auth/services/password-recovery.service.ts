import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as argon2 from 'argon2';
import type { Queue } from 'bullmq';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { EmailDeliveryService } from '../../mail/services/email-delivery.service';
import { AUTH_JOBS, AUTH_QUEUE } from '../auth.constants';
import type { ResetPasswordDto } from '../dto/password-recovery.dto';
import type { PasswordResetJob } from '../interfaces/verification-jobs.interface';
import { SessionRevocationNotifier } from './session-revocation.notifier';

const codeTtlMs = 10 * 60 * 1000;
const maxCodeAttempts = 5;
const accepted = {
  success: true,
  message: 'If the account is eligible, a password reset code will be sent',
};

@Injectable()
export class PasswordRecoveryService {
  private readonly secret: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: EmailDeliveryService,
    @InjectQueue(AUTH_QUEUE) private readonly queue: Queue<PasswordResetJob>,
    private readonly revocations: SessionRevocationNotifier,
    config: ConfigService,
  ) {
    this.secret = config.getOrThrow<string>('OTP_SECRET');
  }

  async request(email: string) {
    try {
      await this.queue.add(
        AUTH_JOBS.SEND_PASSWORD_RESET,
        { email: email.trim().toLowerCase() },
        { jobId: randomUUID() },
      );
    } catch {
      throw new ServiceUnavailableException(
        'Password recovery temporarily unavailable',
      );
    }
    return accepted;
  }

  async sendCode(address: string, requestId: string, timestamp: number) {
    const email = address.trim().toLowerCase();
    const requestedAt = new Date(timestamp);
    const expiresAt = new Date(timestamp + codeTtlMs);
    if (expiresAt.getTime() <= Date.now()) return;

    // Derive the same code on retries without putting it in the queue.
    const digest = this.digest(`generate:${email}:${requestId}`);
    const code = (parseInt(digest.slice(0, 12), 16) % 1_000_000)
      .toString()
      .padStart(6, '0');
    const codeHash = this.hashCode(requestId, code);

    // Serialize with password changes on the user row. A stale job cannot replace a newer code.
    await this.prisma.$executeRaw`
      WITH eligible AS (
        SELECT id FROM users
        WHERE email = ${email} AND password IS NOT NULL AND email_verified_at IS NOT NULL
          AND updated_at <= ${requestedAt}
        FOR SHARE
      )
      INSERT INTO password_resets (user_id, request_id, code_hash, requested_at, expires_at)
      SELECT id, ${requestId}::uuid, ${codeHash}, ${requestedAt}, ${expiresAt} FROM eligible
      ON CONFLICT (user_id) DO UPDATE SET
        request_id = EXCLUDED.request_id, code_hash = EXCLUDED.code_hash,
        requested_at = EXCLUDED.requested_at, expires_at = EXCLUDED.expires_at,
        attempts = 0, consumed_at = NULL
      WHERE (password_resets.requested_at, password_resets.request_id)
        < (EXCLUDED.requested_at, EXCLUDED.request_id)
    `;

    const active = await this.prisma.passwordReset.findFirst({
      where: {
        requestId,
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: maxCodeAttempts },
        user: {
          email,
          password: { not: null },
          emailVerifiedAt: { not: null },
        },
      },
      select: { userId: true },
    });
    if (!active) return;

    await this.delivery.send(
      email,
      'Reset your Chatly password',
      `<p>Your Chatly password reset code is <strong>${code}</strong>.</p><p>It expires 10 minutes after your request. If you did not request it, ignore this email.</p>`,
      `auth/password-reset/${requestId}`,
    );
  }

  async reset({ email: address, code, newPassword }: ResetPasswordDto) {
    const email = address.trim().toLowerCase();
    const active = await this.prisma.passwordReset.findFirst({
      where: {
        consumedAt: null,
        expiresAt: { gt: new Date() },
        attempts: { lt: maxCodeAttempts },
        user: {
          email,
          password: { not: null },
          emailVerifiedAt: { not: null },
        },
      },
      select: { userId: true, requestId: true, codeHash: true },
    });
    if (!active) throw new BadRequestException('Invalid or expired reset code');

    const conditions = {
      userId: active.userId,
      requestId: active.requestId,
      consumedAt: null,
      attempts: { lt: maxCodeAttempts },
    };
    if (
      !timingSafeEqual(
        Buffer.from(active.codeHash, 'hex'),
        Buffer.from(this.hashCode(active.requestId, code), 'hex'),
      )
    ) {
      await this.prisma.passwordReset.updateMany({
        where: { ...conditions, expiresAt: { gt: new Date() } },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('Invalid or expired reset code');
    }

    const password = await argon2.hash(newPassword, { type: argon2.argon2id });
    await this.prisma.$transaction(async (tx) => {
      const users = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM users WHERE id = ${active.userId}::uuid
          AND email = ${email} AND password IS NOT NULL AND email_verified_at IS NOT NULL
        FOR UPDATE
      `;
      if (!users.length)
        throw new BadRequestException('Invalid or expired reset code');

      const now = new Date();
      const { count } = await tx.passwordReset.updateMany({
        where: { ...conditions, expiresAt: { gt: now } },
        data: { consumedAt: now },
      });
      if (count !== 1)
        throw new BadRequestException('Invalid or expired reset code');

      await tx.user.update({
        where: { id: active.userId },
        data: { password },
      });
      await tx.sessions.deleteMany({ where: { userId: active.userId } });
    });
    this.revocations.revokeUser(active.userId);
    return { success: true, message: 'Password reset successful' };
  }

  private hashCode(requestId: string, code: string) {
    return this.digest(`verify:${requestId}:${code}`);
  }

  private digest(value: string) {
    return createHmac('sha256', this.secret)
      .update(`password-reset:${value}`)
      .digest('hex');
  }
}
