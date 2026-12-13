import {
  Body,
  Controller,
  Get,
  Header,
  HttpStatus,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  UsePipes,
  ValidationPipe,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBody,
  ApiConsumes,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
} from '@nestjs/swagger';
import { IsUUID, ValidateIf } from 'class-validator';
import type { Request, Response } from 'express';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { CloudinaryService } from '../../infrastructure/storage/cloudinary.service';
import {
  chatImageMaxBytes,
  ImageStorageService,
} from '../../infrastructure/storage/image-storage.service';
import { ACCESS_COOKIE } from '../auth/auth-cookies';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { SessionCsrfGuard } from '../auth/guards/session-csrf.guard';
import type { AccessPrincipal } from '../auth/services/session.service';
import {
  lockGroup,
  requireActiveMember,
} from '../conversations/conversation-access';
import { MessageEventsService } from './message-events.service';
import { MessagesService } from './messages.service';

type AuthenticatedRequest = Request & { user: AccessPrincipal };

class SendImageDto {
  @IsUUID()
  clientMessageId!: string;

  @ValidateIf((_object, value: unknown) => value !== undefined)
  @IsUUID()
  replyToId?: string;
}

@Controller('conversations/:conversationId/attachments')
@UseGuards(AccessTokenGuard)
@ApiCookieAuth(ACCESS_COOKIE)
export class AttachmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cloud: CloudinaryService,
    private readonly images: ImageStorageService,
    private readonly messages: MessagesService,
    private readonly events: MessageEventsService,
  ) {}

  @Post()
  @UseGuards(SessionCsrfGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: {
        fileSize: chatImageMaxBytes,
        files: 1,
        fields: 2,
        fieldSize: 128,
      },
    }),
  )
  @UsePipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    }),
  )
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'X-CSRF-Protection', required: true })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file', 'clientMessageId'],
      properties: {
        file: { type: 'string', format: 'binary' },
        clientMessageId: { type: 'string', format: 'uuid' },
        replyToId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiOperation({
    summary: 'Send an authenticated image as a conversation message',
  })
  async upload(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Body() dto: SendImageDto,
    @Res({ passthrough: true }) response: Response,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    const userId = request.user.profile.id;
    await requireActiveMember(this.prisma, conversationId, userId);
    const image = await this.images.prepare(file, userId, true);
    let result = await this.messages.checkImageRetry(
      conversationId,
      userId,
      dto.clientMessageId,
      image.fingerprint,
      dto.replyToId,
    );
    if (!result) {
      const asset = await this.images.stage(image.bytes, true);
      result = await this.messages.sendImage(
        conversationId,
        userId,
        dto.clientMessageId,
        image.fingerprint,
        {
          ...image.metadata,
          assetId: asset.id,
        },
        dto.replyToId,
      );
    }
    if (result.created)
      this.events.publish({ name: 'message:new', data: result.message });
    response.status(result.created ? HttpStatus.CREATED : HttpStatus.OK);
    return { success: true, data: result.message };
  }

  @Get(':attachmentId')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @ApiOperation({
    summary: 'Read a visible image with the current conversation membership',
  })
  async read(
    @Req() request: AuthenticatedRequest,
    @Param('conversationId', new ParseUUIDPipe()) conversationId: string,
    @Param('attachmentId', new ParseUUIDPipe()) attachmentId: string,
  ) {
    const userId = request.user.profile.id;
    const asset = await this.getVisibleAsset(
      conversationId,
      attachmentId,
      userId,
    );
    const response = await this.cloud.read(asset);
    const bytes = await this.readBounded(response);
    await this.getVisibleAsset(conversationId, attachmentId, userId);
    return new StreamableFile(bytes, {
      type: 'image/webp',
      length: bytes.length,
    });
  }

  private async getVisibleAsset(
    conversationId: string,
    attachmentId: string,
    userId: string,
  ) {
    return this.prisma.$transaction(async (transaction) => {
      await lockGroup(transaction, conversationId, 'read');
      const { visibleAfterSequence: joinedAfterSequence } =
        await requireActiveMember(transaction, conversationId, userId);
      const attachment = await transaction.attachment.findFirst({
        where: {
          id: attachmentId,
          message: {
            conversationId,
            deletedAt: null,
            hiddenBy: { none: { userId } },
            sequence: { gt: joinedAfterSequence },
          },
          asset: { state: 'ACTIVE', restricted: true },
        },
        select: { asset: { select: { publicId: true, restricted: true } } },
      });
      if (!attachment?.asset) throw new NotFoundException('Image not found');
      return attachment.asset;
    });
  }

  private async readBounded(response: globalThis.Response): Promise<Buffer> {
    const reader = response.body?.getReader();
    if (!reader) throw new ServiceUnavailableException('Image unavailable');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return Buffer.concat(chunks, size);
        size += chunk.value.byteLength;
        if (size > chatImageMaxBytes) {
          await reader.cancel();
          throw new ServiceUnavailableException('Image unavailable');
        }
        chunks.push(chunk.value);
      }
    } catch {
      throw new ServiceUnavailableException('Image unavailable');
    } finally {
      reader.releaseLock();
    }
  }
}
