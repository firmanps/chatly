import { Module } from '@nestjs/common';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { ConversationsController } from './conversations.controller';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { ConversationsService } from './conversations.service';
import { GroupsController } from './groups.controller';
import { GroupsService } from './groups.service';
import { GroupEventsService } from './group-events.service';
import { MessagesModule } from '../messages/messages.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';

@Module({
  imports: [RedisModule, MessagesModule, StorageModule],
  controllers: [ConversationsController, GroupsController],
  providers: [
    ConversationsRateLimitService,
    ConversationsService,
    GroupsService,
    GroupEventsService,
  ],
  exports: [GroupEventsService],
})
export class ConversationsModule {}
