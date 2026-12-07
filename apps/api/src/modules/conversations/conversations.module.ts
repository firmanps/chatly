import { Module } from '@nestjs/common';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { ConversationsController } from './conversations.controller';
import { ConversationsRateLimitService } from './conversations-rate-limit.service';
import { ConversationsService } from './conversations.service';

@Module({
  imports: [RedisModule],
  controllers: [ConversationsController],
  providers: [ConversationsRateLimitService, ConversationsService],
})
export class ConversationsModule {}
