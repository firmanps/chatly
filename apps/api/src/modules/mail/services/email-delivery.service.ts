import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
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
    const { error } = await this.resend.emails.send(
      {
        from: this.from,
        to,
        subject,
        html,
      },
      {
        idempotencyKey,
      },
    );

    if (error) {
      throw new Error(`Email delivery failed: ${error.name}`);
    }
  }
}
