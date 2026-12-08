import { Module } from '@nestjs/common';
import { RedisModule } from '../redis/redis.module';
import { CloudinaryService } from './cloudinary.service';
import { ImageStorageService } from './image-storage.service';

@Module({
  imports: [RedisModule],
  providers: [CloudinaryService, ImageStorageService],
  exports: [CloudinaryService, ImageStorageService],
})
export class StorageModule {}
