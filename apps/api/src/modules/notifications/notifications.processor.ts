import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import {
  NotificationsService,
  notificationQueue,
  type NotificationJob,
} from './notifications.service';

@Processor(notificationQueue)
export class NotificationsProcessor extends WorkerHost {
  constructor(private readonly notifications: NotificationsService) {
    super();
  }

  async process(job: Job<NotificationJob>): Promise<void> {
    await this.notifications.createForMessage(job.data.messageId);
  }
}
