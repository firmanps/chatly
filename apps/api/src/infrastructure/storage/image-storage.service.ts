import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  PayloadTooLargeException,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { PrismaService } from '../prisma/prisma.service';
import { RedisRateLimitService } from '../redis/redis-rate-limit.service';
import { CloudinaryService } from './cloudinary.service';

export const avatarMaxBytes = 2 * 1024 * 1024;
export const chatImageMaxBytes = 5 * 1024 * 1024;
const acceptedFormats = new Set(['jpeg', 'png', 'webp']);
const maximumInputPixels = 16_000_000;
const pendingLifetime = 60 * 60 * 1000;
const cleanupInterval = 60_000;
const sharp = createRequire(__filename)(
  'sharp',
) as typeof import('sharp').default;

@Injectable()
export class ImageStorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ImageStorageService.name);
  private timer?: NodeJS.Timeout;
  private cleanup?: Promise<void>;

  constructor(
    private readonly config: ConfigService,
    private readonly cloud: CloudinaryService,
    private readonly prisma: PrismaService,
    private readonly rateLimit: RedisRateLimitService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (!this.cleanup) {
        this.cleanup = this.cleanExpiredAssets()
          .catch(() => this.logger.warn('Image cleanup unavailable'))
          .finally(() => {
            this.cleanup = undefined;
          });
      }
    }, cleanupInterval).unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.cleanup;
  }

  async prepare(
    file: Express.Multer.File | undefined,
    userId: string,
    restricted: boolean,
  ) {
    const limit = restricted ? chatImageMaxBytes : avatarMaxBytes;
    const name = restricted
      ? 'UPLOAD_CHAT_IMAGE_MAX_SIZE'
      : 'UPLOAD_AVATAR_MAX_SIZE';
    const configuredLimit = Number(this.config.get(name, limit));
    if (
      !Number.isSafeInteger(configuredLimit) ||
      configuredLimit <= 0 ||
      configuredLimit > limit
    ) {
      throw new Error(`Invalid ${name}`);
    }
    if (!file?.size) throw new BadRequestException('Image file is required');
    if (file.size > configuredLimit)
      throw new PayloadTooLargeException('Image is too large');
    await this.rateLimit.consume(
      [`media:upload:${userId}`],
      [12],
      60,
      'Image upload temporarily unavailable',
    );

    const image = sharp(file.buffer, {
      limitInputPixels: maximumInputPixels,
      failOn: 'warning',
    });
    try {
      const metadata = await image.metadata();
      if (
        !metadata.format ||
        !acceptedFormats.has(metadata.format) ||
        (metadata.pages ?? 1) > 1
      ) {
        throw new UnsupportedMediaTypeException(
          'Expected a static JPEG, PNG or WebP image',
        );
      }
      const dimension = restricted ? 2048 : 512;
      const { data, info } = await image
        .rotate()
        .resize({
          width: dimension,
          height: dimension,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 82 })
        .toBuffer({ resolveWithObject: true });
      if (data.length > configuredLimit)
        throw new PayloadTooLargeException('Normalized image is too large');
      return {
        bytes: data,
        fingerprint: createHash('sha256').update(file.buffer).digest('hex'),
        metadata: {
          width: info.width,
          height: info.height,
          sizeBytes: info.size,
          mimeType: 'image/webp',
        },
      };
    } catch (error) {
      if (
        error instanceof PayloadTooLargeException ||
        error instanceof UnsupportedMediaTypeException
      )
        throw error;
      throw new UnsupportedMediaTypeException(
        'Invalid image or image dimensions exceed the limit',
      );
    }
  }

  async stage(bytes: Buffer, restricted: boolean) {
    const key = restricted
      ? 'CLOUDINARY_CHAT_FOLDER'
      : 'CLOUDINARY_AVATAR_FOLDER';
    const folder =
      this.config.get<string>(key) ||
      (restricted ? 'chatly/messages/images' : 'chatly/avatars');
    const asset = await this.prisma.mediaAsset.create({
      data: {
        publicId: `${folder.replace(/\/+$/, '')}/${randomUUID()}`,
        restricted,
        cleanupAfter: new Date(Date.now() + pendingLifetime),
      },
    });
    const url = await this.cloud.upload(asset, bytes);
    return { id: asset.id, url };
  }

  async cleanExpiredAssets() {
    const now = new Date();
    const due = await this.prisma.mediaAsset.findMany({
      where: {
        state: { in: ['PENDING', 'DELETING'] },
        cleanupAfter: { lte: now },
      },
      orderBy: { cleanupAfter: 'asc' },
      take: 25,
    });
    for (const asset of due) {
      const claim = await this.prisma.mediaAsset.updateMany({
        where: {
          id: asset.id,
          state: { in: ['PENDING', 'DELETING'] },
          cleanupAfter: { lte: now },
        },
        data: {
          state: 'DELETING',
          cleanupAfter: new Date(Date.now() + 5 * cleanupInterval),
        },
      });
      if (!claim.count) continue;
      try {
        await this.cloud.remove(asset);
        await this.prisma.mediaAsset.deleteMany({
          where: { id: asset.id, state: 'DELETING' },
        });
      } catch {
        this.logger.warn('Image cleanup will retry');
      }
    }
  }
}
