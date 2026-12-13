import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { UnrecoverableError } from 'bullmq';
import { Resend } from 'resend';

@Injectable()
export class EmailDeliveryService {
  private readonly resend: Resend;
  private readonly from: string;

  constructor(configService: ConfigService) {
    this.resend = new Resend(
      configService.getOrThrow<string>('RESEND_API_KEY'),
    );

    this.from = configService.getOrThrow<string>('MAIL_FROM');
  }

  async send(
    to: string,
    subject: string,
    html: string,
    idempotencyKey: string,
  ): Promise<void> {
    const { error } = await this.resend.emails
      .send(
        {
          from: this.from,
          to,
          subject,
          html,
        },
        {
          idempotencyKey,
        },
      )
      .catch(() => {
        throw new Error('Email delivery temporarily unavailable');
      });

    if (error) {
      const status = error.statusCode;
      if (
        error.name !== 'concurrent_idempotent_requests' &&
        status !== null &&
        status >= 400 &&
        status < 500 &&
        status !== 408 &&
        status !== 429
      ) {
        throw new UnrecoverableError('Email provider rejected the request');
      }
      throw new Error('Email delivery temporarily unavailable');
    }
  }
}
