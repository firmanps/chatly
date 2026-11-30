import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './services/otp.service';

@Module({
  imports: [],
  controllers: [AuthController],
  providers: [AuthService, OtpService],
})
export class AuthModule {}
