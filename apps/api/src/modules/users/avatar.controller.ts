import {
  Controller,
  Header,
  NotFoundException,
  Patch,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
} from '@nestjs/swagger';
import type { Request } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import {
  avatarMaxBytes,
  ImageStorageService,
} from '../../infrastructure/storage/image-storage.service';
import {
  activateAsset,
  retireAsset,
} from '../../infrastructure/storage/media-asset-state';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';

@Controller('users/me/avatar')
@UseGuards(AccessTokenGuard, SessionCsrfGuard)
@ApiCookieAuth(ACCESS_COOKIE)
export class AvatarController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly images: ImageStorageService,
  ) {}

  @Patch()
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({ summary: 'Replace your public profile image' })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: avatarMaxBytes, files: 1, fields: 0 },
    }),
  )
  async upload(
    @Req() request: Request & { user: AccessPrincipal },
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const userId = request.user.profile.id;
    const image = await this.images.prepare(file, userId, false);
    const asset = await this.images.stage(image.bytes, false);
    const data = await this.prisma.$transaction(async (transaction) => {
      const [user] = await transaction.$queryRaw<
        { avatarAssetId: string | null }[]
      >`
        SELECT avatar_asset_id AS "avatarAssetId" FROM users WHERE id = ${userId}::uuid FOR UPDATE
      `;
      if (!user) throw new NotFoundException('User not found');
      await activateAsset(transaction, asset.id, false);
      const profile = await transaction.user.update({
        where: { id: userId },
        data: { avatar: asset.url, avatarAssetId: asset.id },
        select: { id: true, name: true, username: true, avatar: true },
      });
      if (user.avatarAssetId)
        await retireAsset(transaction, user.avatarAssetId);
      return profile;
    });
    return { success: true, data };
  }
}
