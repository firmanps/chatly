import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import * as argon2 from 'argon2';
import { Queue } from 'bullmq';
import { randomBytes } from 'node:crypto';

import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { generatedUsername } from '../../common/username';
import { AUTH_JOBS, AUTH_QUEUE } from './auth.constants';
import { LoginDto } from './dto/login.dto';
import { RegisterDto } from './dto/register.dto';
import { ResendOtpDto } from './dto/resend-otp.dto';
import { VerifyEmailDto } from './dto/verify-email.dto';
import { VerificationJob } from './interfaces/verification-jobs.interface';
import { OtpService } from './services/otp.service';
import { PendingRegistrationService } from './services/pending-registration.service';
import { SessionService } from './services/session.service';
import { AuthRateLimitService } from './services/auth-rate-limit.service';

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger(AuthService.name);
  private dummyPasswordHash: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pendingRegistrationService: PendingRegistrationService,
    private readonly otpService: OtpService,
    private readonly sessionService: SessionService,
    private readonly rateLimit: AuthRateLimitService,

    @InjectQueue(AUTH_QUEUE)
    private readonly authQueue: Queue<VerificationJob>,
  ) {}

  async onModuleInit(): Promise<void> {
    this.dummyPasswordHash = await argon2.hash(randomBytes(32), {
      type: argon2.argon2id,
    });
  }

  async login(dto: LoginDto) {
    const { id, password } = await this.localCredentials(dto);
    return {
      success: true,
      message: 'Login successful',
      data: await this.sessionService.create(id, password),
    };
  }

  async verifyLocalCredentials(dto: LoginDto): Promise<string> {
    return (await this.localCredentials(dto)).id;
  }

  private async localCredentials(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({
      where: { email: dto.email.trim().toLowerCase() },
      select: { id: true, password: true, emailVerifiedAt: true },
    });

    const passwordMatches = await argon2.verify(
      user?.password ?? this.dummyPasswordHash,
      dto.password,
    );
    if (!user?.password || !passwordMatches) {
      throw new UnauthorizedException('Invalid email or password');
    }
    if (!user.emailVerifiedAt) {
      throw new ForbiddenException('Email is not verified');
    }

    return { id: user.id, password: user.password };
  }

  async register(dto: RegisterDto) {
    const { name, password } = dto;
    const username = dto.username.toLowerCase();
    const email = dto.email.trim().toLowerCase();

    if (
      await this.prisma.user.findUnique({
        where: { username },
        select: { id: true },
      })
    ) {
      throw new ConflictException('Username is already taken');
    }

    // 1. Periksa apakah email sudah terdaftar
    const existingUser = await this.prisma.user.findUnique({
      where: { email },
      select: { id: true },
    });

    // 2. Hash password
    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    // 3. Simpan registrasi sementara ke Redis
    const registrationId = await this.pendingRegistrationService.create({
      name,
      username,
      email,
      password: passwordHash,
      existingAccount: existingUser !== null,
    });

    // 4. Tambahkan job pengiriman OTP
    try {
      await this.otpService.initializeDelivery(registrationId);
      await this.authQueue.add(
        AUTH_JOBS.SEND_VERIFICATION_OTP,
        { registrationId },
        { jobId: registrationId },
      );
    } catch {
      this.logger.error('Failed to enqueue registration OTP');

      try {
        await this.pendingRegistrationService.delete(registrationId);
      } catch {
        this.logger.warn('Registration cleanup failed; TTL will remove it');
      }

      throw new ServiceUnavailableException(
        'Unable to queue verification email',
      );
    }

    this.logger.log('Pending registration created');

    // 5. Response ke frontend
    return {
      success: true,
      message: 'Check your email to continue',
      data: {
        registrationId,
        email,
        requiresVerification: true,
      },
    };
  }

  async resendOtp(dto: ResendOtpDto) {
    const { registrationId } = dto;

    const resend = await this.otpService.prepareResend(registrationId);

    try {
      await this.authQueue.add(
        AUTH_JOBS.SEND_VERIFICATION_OTP,
        {
          registrationId,
        },
        {
          jobId: resend.jobId,
        },
      );
    } catch {
      this.logger.error('Failed to enqueue OTP resend');

      try {
        await this.otpService.rollbackResend(registrationId, resend);
      } catch {
        this.logger.warn(
          'OTP resend rollback failed; cooldown and OTP TTL still apply',
        );
      }

      throw new ServiceUnavailableException(
        'Unable to queue verification email',
      );
    }

    this.logger.log('OTP resend queued successfully');

    return {
      success: true,
      message: 'Verification email queued successfully',
      data: {
        registrationId,
      },
    };
  }

  async verifyEmail(dto: VerifyEmailDto) {
    const { registrationId, otp } = dto;

    // 1. Ambil data registrasi sementara
    const registration =
      await this.pendingRegistrationService.findById(registrationId);

    if (!registration) {
      throw new GoneException('Registration expired. Please register again');
    }

    await this.rateLimit.check('verify-email', undefined, registration.email);

    // 2. Validasi OTP
    const isValid = await this.otpService.verify(registrationId, otp);

    if (!isValid || registration.existingAccount) {
      throw new BadRequestException('Invalid or expired OTP');
    }

    // 3. Simpan user ke PostgreSQL
    const select = {
      id: true,
      name: true,
      username: true,
      email: true,
      avatar: true,
      emailVerifiedAt: true,
      createdAt: true,
    } as const;

    const username = registration.username ?? generatedUsername(registrationId);
    const user = await this.prisma.user
      .create({
        data: {
          id: registrationId,
          name: registration.name,
          username,
          email: registration.email,
          password: registration.password,
          emailVerifiedAt: new Date(),
        },
        select,
      })
      .catch(async (error: unknown) => {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          const existingUser = await this.prisma.user.findUnique({
            where: { id: registrationId },
            select,
          });

          if (
            existingUser?.email === registration.email &&
            existingUser.emailVerifiedAt
          ) {
            return existingUser;
          }

          if (
            await this.prisma.user.findUnique({
              where: { username },
              select: { id: true },
            })
          ) {
            throw new ConflictException(
              'Username is already taken. Choose another username and register again.',
            );
          }
          throw new ConflictException('Email already registered');
        }

        throw error;
      });

    // 4. Bersihkan data registrasi di Redis
    try {
      await this.pendingRegistrationService.delete(registrationId);
    } catch {
      this.logger.warn('Registration cleanup failed; TTL will remove it');
    }

    this.logger.log(`Email verified: ${user.id}`);

    // 5. Response ke client
    return {
      success: true,
      message: 'Email verification successful',
      data: user,
    };
  }
}
