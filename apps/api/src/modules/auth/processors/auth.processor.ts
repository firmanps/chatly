import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';

import { AUTH_JOBS, AUTH_QUEUE } from '../auth.constants';
import { OtpService } from '../services/otp.service';
import { PendingRegistrationService } from '../services/pending-registration.service';

import { EmailDeliveryService } from '../../mail/services/email-delivery.service';
import { verificationTemplate } from '../../mail/templates/verification.template';
import type {
  PasswordResetJob,
  VerificationJob,
} from '../interfaces/verification-jobs.interface';
import { PasswordRecoveryService } from '../services/password-recovery.service';

@Processor(AUTH_QUEUE, {
  concurrency: 5,
})
export class AuthProcessor extends WorkerHost {
  private readonly logger = new Logger(AuthProcessor.name);

  constructor(
    private readonly pendingRegistrationService: PendingRegistrationService,
    private readonly otpService: OtpService,
    private readonly emailDeliveryService: EmailDeliveryService,
    private readonly recovery: PasswordRecoveryService,
  ) {
    super();
  }

  async process(job: Job<VerificationJob | PasswordResetJob>): Promise<void> {
    try {
      await this.deliver(job);
    } catch (error) {
      if (error instanceof UnrecoverableError) throw error;
      // BullMQ retains failure messages and stacks with the job.
      throw new Error('Auth email delivery attempt failed');
    }
  }

  private async deliver(
    job: Job<VerificationJob | PasswordResetJob>,
  ): Promise<void> {
    if (!job.id) {
      throw new UnrecoverableError('Invalid job ID');
    }
    if (job.name === AUTH_JOBS.SEND_PASSWORD_RESET && 'email' in job.data) {
      await this.recovery.sendCode(job.data.email, job.id, job.timestamp);
      return;
    }
    if (
      job.name !== AUTH_JOBS.SEND_VERIFICATION_OTP ||
      !('registrationId' in job.data)
    ) {
      throw new UnrecoverableError('Unknown auth job');
    }

    const { registrationId } = job.data;

    // 1. Ambil data registrasi dari Redis
    const registration =
      await this.pendingRegistrationService.findById(registrationId);

    if (!registration) {
      this.logger.warn('Pending registration expired');
      return;
    }

    // 2. Generate OTP dan simpan hash ke Redis
    const otp = await this.otpService.createForJob(
      registrationId,
      job.id,
      job.timestamp,
    );

    if (!otp) {
      this.logger.warn('OTP is no longer available');
      return;
    }

    // 3. Kirim email verifikasi
    if (registration.existingAccount) {
      await this.emailDeliveryService.send(
        registration.email,
        'Your Chatly account',
        '<p>This email is already registered. Use your usual sign-in method, or request a password reset if you use a local password.</p>',
        `auth/account-notice/${job.id}`,
      );
      return;
    }
    await this.emailDeliveryService.send(
      registration.email,
      'Verify your email',
      verificationTemplate(otp),
      `auth/verification/${job.id}`,
    );

    this.logger.log('Verification email accepted');
  }

  @OnWorkerEvent('error')
  onError() {
    this.logger.error('Auth worker connection or processing error');
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    if (
      !job ||
      error instanceof UnrecoverableError ||
      job.attemptsMade >= (job.opts.attempts ?? 1)
    ) {
      this.logger.error('Auth email job failed permanently');
    } else {
      this.logger.warn('Auth email job failed and will retry');
    }
  }
}
