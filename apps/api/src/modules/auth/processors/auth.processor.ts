import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, UnrecoverableError } from 'bullmq';

import { AUTH_JOBS, AUTH_QUEUE } from '../auth.constants';
import { OtpService } from '../services/otp.service';
import { PendingRegistrationService } from '../services/pending-registration.service';

import { EmailDeliveryService } from '../../mail/services/email-delivery.service';
import { verificationTemplate } from '../../mail/templates/verification.template';
import { VerificationJob } from '../interfaces/verification-jobs.interface';

@Processor(AUTH_QUEUE, {
  concurrency: 5,
})
export class AuthProcessor extends WorkerHost {
  private readonly logger = new Logger(AuthProcessor.name);

  constructor(
    private readonly pendingRegistrationService: PendingRegistrationService,
    private readonly otpService: OtpService,
    private readonly emailDeliveryService: EmailDeliveryService,
  ) {
    super();
  }

  async process(job: Job<VerificationJob>): Promise<void> {
    if (job.name !== AUTH_JOBS.SEND_VERIFICATION_OTP) {
      throw new UnrecoverableError('Unknown auth job');
    }

    if (!job.id) {
      throw new UnrecoverableError('Invalid job ID');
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
    await this.emailDeliveryService.send(
      registration.email,
      'Verify your email',
      verificationTemplate(otp),
      `auth/verification/${job.id}`,
    );

    this.logger.log(`Verification email job ${job.id} accepted`);
  }
}
