import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MAIL_QUEUE } from './mail.constants';
import { MailController } from './mail.controller';
import { MailService } from './mail.service';
import { MailProcessor } from './processors/mail.processor';
import { EmailDeliveryService } from './services/email-delivery.service';

@Module({
  imports: [
    ConfigModule,
    BullModule.registerQueue({
      name: MAIL_QUEUE,
    }),
  ],
  providers: [MailService, MailProcessor, EmailDeliveryService],
  exports: [MailService, EmailDeliveryService],
  controllers: [MailController],
})
export class MailModule {}
