import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { NotificationsController } from './notifications.controller';
import { NotificationsProcessor } from './notifications.processor';
import {
  NotificationsService,
  notificationQueue,
} from './notifications.service';

@Module({
  imports: [BullModule.registerQueue({ name: notificationQueue })],
  controllers: [NotificationsController],
  providers: [NotificationsProcessor, NotificationsService],
})
export class NotificationsModule {}
