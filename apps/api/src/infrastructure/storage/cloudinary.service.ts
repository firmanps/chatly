import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';

export interface CloudAsset {
  publicId: string;
  restricted: boolean;
}

@Injectable()
export class CloudinaryService {
  private readonly configured: boolean;
  private readonly dynamicFolders: boolean;

  constructor(config: ConfigService) {
    const cloudName = config.get<string>('CLOUDINARY_CLOUD_NAME');
    const apiKey = config.get<string>('CLOUDINARY_API_KEY');
    const apiSecret = config.get<string>('CLOUDINARY_API_SECRET');
    const folderMode = config.get<string>('CLOUDINARY_FOLDER_MODE', 'dynamic');
    if (folderMode !== 'dynamic' && folderMode !== 'fixed') {
      throw new Error('CLOUDINARY_FOLDER_MODE must be dynamic or fixed');
    }
    this.dynamicFolders = folderMode === 'dynamic';
    this.configured = Boolean(cloudName && apiKey && apiSecret);
    if (this.configured) {
      cloudinary.config({
        cloud_name: cloudName,
        api_key: apiKey,
        api_secret: apiSecret,
        secure: true,
      });
    }
  }

  async upload(asset: CloudAsset, bytes: Buffer): Promise<string> {
    this.requireConfigured();
    const folder = asset.publicId.split('/').slice(0, -1).join('/');
    return new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          public_id: asset.publicId,
          ...(this.dynamicFolders && folder ? { asset_folder: folder } : {}),
          resource_type: 'image',
          type: asset.restricted ? 'authenticated' : 'upload',
          overwrite: false,
          format: 'webp',
          timeout: 15000,
        },
        (error, result) => {
          if (error || !result?.secure_url) reject(this.unavailable());
          else resolve(result.secure_url);
        },
      );
      stream.on('error', () => reject(this.unavailable()));
      stream.end(bytes);
    });
  }

  async read(asset: CloudAsset): Promise<Response> {
    this.requireConfigured();
    try {
      const url = cloudinary.utils.private_download_url(
        asset.publicId,
        'webp',
        {
          resource_type: 'image',
          type: 'authenticated',
          expires_at: Math.floor(Date.now() / 1000) + 60,
          attachment: false,
        },
      );
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15000),
        redirect: 'error',
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw this.unavailable();
      }
      return response;
    } catch {
      throw this.unavailable();
    }
  }

  async remove(asset: CloudAsset): Promise<void> {
    this.requireConfigured();
    try {
      const options = {
        resource_type: 'image',
        type: asset.restricted ? 'authenticated' : 'upload',
        invalidate: true,
        timeout: 15000,
      } as const;
      const result: unknown = await cloudinary.uploader.destroy(
        asset.publicId,
        options,
      );
      if (
        !result ||
        typeof result !== 'object' ||
        !('result' in result) ||
        (result.result !== 'ok' && result.result !== 'not found')
      )
        throw this.unavailable();
    } catch {
      throw this.unavailable();
    }
  }

  private requireConfigured(): void {
    if (!this.configured) throw this.unavailable();
  }

  private unavailable() {
    return new ServiceUnavailableException(
      'Image storage temporarily unavailable',
    );
  }
}
