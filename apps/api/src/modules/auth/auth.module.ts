import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { MailModule } from '../mail/mail.module';
import { AuthCookies } from './auth-cookies';
import { AUTH_QUEUE } from './auth.constants';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { GoogleAuthController } from './google-auth.controller';
import { AuthProcessor } from './processors/auth.processor';
import { OtpService } from './services/otp.service';
import { PendingRegistrationService } from './services/pending-registration.service';
import { SessionService } from './services/session.service';
import { GoogleAuthService } from './services/google-auth.service';
import { GoogleOidcService } from './services/google-oidc.service';
import { AccessTokenStrategy } from './strategies/access-token.strategy';
import { AuthRateLimitService } from './services/auth-rate-limit.service';
import { PasswordRecoveryService } from './services/password-recovery.service';
import { SessionRevocationNotifier } from './services/session-revocation.notifier';

@Module({
  imports: [
    MailModule,
    JwtModule.register({}),
    PassportModule,
    BullModule.registerQueue({
      name: AUTH_QUEUE,
    }),
  ],
  controllers: [AuthController, GoogleAuthController],
  providers: [
    AuthService,
    AuthRateLimitService,
    PasswordRecoveryService,
    GoogleAuthService,
    GoogleOidcService,
    OtpService,
    PendingRegistrationService,
    SessionService,
    SessionRevocationNotifier,
    AuthCookies,
    AccessTokenStrategy,
    AuthProcessor,
  ],
  exports: [SessionService, SessionRevocationNotifier],
})
export class AuthModule {}
