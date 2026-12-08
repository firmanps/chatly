import { Module } from '@nestjs/common';
import { RedisModule } from '../../infrastructure/redis/redis.module';
import { UsersController } from './users.controller';
import { UsersRateLimitService } from './users-rate-limit.service';
import { UsersService } from './users.service';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { AvatarController } from './avatar.controller';

@Module({
  imports: [RedisModule, StorageModule],
  controllers: [UsersController, AvatarController],
  providers: [UsersRateLimitService, UsersService],
})
export class UsersModule {}
