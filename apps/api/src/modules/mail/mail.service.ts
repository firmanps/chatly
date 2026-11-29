import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Queue } from 'bullmq';
import { MailJob } from './interfaces/mail-job.interface';
import { MAIL_JOBS, MAIL_QUEUE } from './mail.constants';

@Injectable()
export class MailService {
  constructor(
    @InjectQueue(MAIL_QUEUE)
    private readonly mailQueue: Queue<MailJob>,
  ) {}

  async sendEmail(data: MailJob) {
    try {
      const job = await this.mailQueue.add(MAIL_JOBS.SEND_EMAIL, data);
      return { jobId: job.id };
    } catch (cause) {
      throw new ServiceUnavailableException('Unable to enqueue email', {
        cause,
      });
    }
  }
}
