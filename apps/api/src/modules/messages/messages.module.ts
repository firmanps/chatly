import { Module } from '@nestjs/common';
import {
  MessageReadsController,
  MessagesController,
} from './messages.controller';
import { MessagesService } from './messages.service';
import { MessageEventsService } from './message-events.service';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { AttachmentsController } from './attachments.controller';

@Module({
  imports: [StorageModule, RedisModule],
  controllers: [
    MessagesController,
    MessageReadsController,
    AttachmentsController,
  ],
  providers: [MessagesService, MessageEventsService],
  exports: [MessagesService, MessageEventsService],
})
export class MessagesModule {}
