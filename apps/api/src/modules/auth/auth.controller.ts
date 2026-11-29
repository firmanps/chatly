import { Body, Controller, Post } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOperation,
} from '@nestjs/swagger';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';

@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @ApiOperation({ summary: 'Register new user' })
  @ApiCreatedResponse({ description: 'Registration successful' })
  @ApiConflictResponse({ description: 'Email or Password Invalid' })
  @ApiBadRequestResponse({ description: 'Invalid request data' })
  register(@Body() dto: RegisterDto) {
    return this.authService.register(dto);
  }
}
