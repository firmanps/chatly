import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { AuthModule } from '../auth/auth.module';
import { MessagesModule } from '../messages/messages.module';
import { ChatGateway } from './chat.gateway';
import { ChatRateLimitService } from './chat-rate-limit.service';
import { ChatTypingService } from './chat-typing.service';
import { ChatPresenceService } from './chat-presence.service';

@Module({
  imports: [AuthModule, JwtModule.register({}), MessagesModule, RedisModule],
  providers: [
    ChatGateway,
    ChatRateLimitService,
    ChatTypingService,
    ChatPresenceService,
  ],
})
export class ChatModule {}
