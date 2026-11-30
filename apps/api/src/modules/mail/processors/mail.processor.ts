import { Logger } from '@nestjs/common';
import { Processor, WorkerHost } from '@nestjs/bullmq';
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
}
