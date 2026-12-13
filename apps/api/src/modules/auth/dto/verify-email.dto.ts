import { ApiProperty } from '@nestjs/swagger';
import { IsUUID, IsString, Matches } from 'class-validator';

export class VerifyEmailDto {
  @ApiProperty({
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsUUID('4')
  registrationId: string;

  @ApiProperty({
    example: '824156',
    minLength: 6,
    maxLength: 6,
  })
  @IsString()
  @Matches(/^\d{6}$/, {
    message: 'OTP must contain exactly 6 digits',
  })
  otp: string;
}
