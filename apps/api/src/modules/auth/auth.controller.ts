import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiGoneResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTooManyRequestsResponse,
} from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}
  @Post('register')
  @ApiOperation({ summary: 'Register new user' })
  @ApiCreatedResponse({
    description: 'Registration pending email verification',
  })
  @ApiConflictResponse({
    description: 'Email already registered',
  })
  @ApiBadRequestResponse({
    description: 'Invalid request data',
  })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }

  @Post('resend-otp')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Resend verification OTP',
  })
  @ApiOkResponse({
    description: 'Verification email queued successfully',
  })
  @ApiGoneResponse({
    description: 'Registration expired',
  })
  @ApiConflictResponse({
    description: 'OTP already verified',
  })
  @ApiTooManyRequestsResponse({
    description: 'Cooldown or resend limit reached',
  })
  @ApiServiceUnavailableResponse({
    description: 'Unable to queue verification email',
  })
  resendOtp(@Body() dto: ResendOtpDto) {
    return this.authService.resendOtp(dto);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify registration email',
  })
  @ApiOkResponse({
    description: 'Email verification successful',
  })
  @ApiBadRequestResponse({
    description: 'Invalid or expired OTP',
  })
  @ApiGoneResponse({
    description: 'Registration expired',
  })
  @ApiConflictResponse({
    description: 'Email already registered',
  })
  verifyEmail(@Body() dto: VerifyEmailDto) {
    return this.authService.verifyEmail(dto);
  }
}
