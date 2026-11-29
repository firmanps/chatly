import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, UnrecoverableError } from 'bullmq';
import { Resend } from 'resend';
import { MailJob } from '../interfaces/mail-job.interface';
import { MAIL_JOBS, MAIL_QUEUE } from '../mail.constants';

@Processor(MAIL_QUEUE, {
  concurrency: 5,
})
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);
  private readonly resend: Resend;
  private readonly from: string;

  constructor(private readonly configService: ConfigService) {
    super();

    this.resend = new Resend(
      this.configService.getOrThrow<string>('RESEND_API_KEY'),
    );

    this.from = this.configService.getOrThrow<string>('MAIL_FROM');
  }

  async process(job: Job<MailJob>): Promise<void> {
    if (job.name !== MAIL_JOBS.SEND_EMAIL) {
      throw new UnrecoverableError('Unknown mail job');
    }

    const { to, subject, html } = job.data;

    const { error } = await this.resend.emails.send(
      {
        from: this.from,
        to,
        subject,
        html,
      },
      {
        idempotencyKey: `mail/${job.id}`,
      },
    );

    if (error) {
      this.logger.error(`Email job ${job.id} failed: ${error.name}`);

      throw new Error(error.name);
    }

    this.logger.log(`Email job ${job.id} accepted by Resend`);
  }
}
