import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { MailModule } from '../mail/mail.module';
import { AUTH_QUEUE } from './auth.constants';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { AuthProcessor } from './processors/auth.processor';
import { OtpService } from './services/otp.service';
import { PendingRegistrationService } from './services/pending-registration.service';

@Module({
  imports: [
    MailModule,
    BullModule.registerQueue({
      name: AUTH_QUEUE,
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    OtpService,
    PendingRegistrationService,
    AuthProcessor,
  ],
})
export class AuthModule {}
