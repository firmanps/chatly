import { Logger } from '@nestjs/common';
import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Job, UnrecoverableError } from 'bullmq';
import { MAIL_QUEUE, MAIL_JOBS } from '../mail.constants';
import { MailJob } from '../interfaces/mail-job.interface';
import { EmailDeliveryService } from '../services/email-delivery.service';

@Processor(MAIL_QUEUE, {
  concurrency: 5,
})
export class MailProcessor extends WorkerHost {
  private readonly logger = new Logger(MailProcessor.name);

  constructor(private readonly emailDeliveryService: EmailDeliveryService) {
    super();
  }

  async process(job: Job<MailJob>): Promise<void> {
    if (job.name !== MAIL_JOBS.SEND_EMAIL) {
      throw new UnrecoverableError('Unknown mail job');
    }

    const { to, subject, html } = job.data;

    await this.emailDeliveryService.send(to, subject, html, `mail/${job.id}`);

    this.logger.log(`Email job ${job.id} completed`);
  }

  @OnWorkerEvent('error')
  onError() {
    this.logger.error('Mail worker connection or processing error');
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job | undefined, error: Error) {
    if (
      !job ||
      error instanceof UnrecoverableError ||
      job.attemptsMade >= (job.opts.attempts ?? 1)
    ) {
      this.logger.error('Mail job failed permanently');
    } else {
      this.logger.warn('Mail job failed and will retry');
    }
  }
}
