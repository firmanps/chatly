import { Module } from '@nestjs/common';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { UsersController } from './users.controller';
import { UsersRateLimitService } from './users-rate-limit.service';
import { UsersService } from './users.service';

@Module({
  imports: [RedisModule],
  controllers: [UsersController],
  providers: [UsersRateLimitService, UsersService],
})
export class UsersModule {}
