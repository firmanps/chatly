import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { AuthModule } from '../auth/auth.module';
import { MessagesModule } from '../messages/messages.module';
import { ChatGateway } from './chat.gateway';
import { ChatRateLimitService } from './chat-rate-limit.service';

@Module({
  imports: [AuthModule, JwtModule.register({}), MessagesModule, RedisModule],
  providers: [ChatGateway, ChatRateLimitService],
})
export class ChatModule {}
