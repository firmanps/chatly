import { ConflictException, Injectable, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';
import { Prisma } from 'src/generated/prisma/client';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { RegisterDto } from './dto/register.dto';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  constructor(private readonly prisma: PrismaService) {}

  async register(dto: RegisterDto) {
    const { name, password } = dto;
    const email = dto.email.trim().toLocaleLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existingUser) {
      throw new ConflictException('Email or Password Invalid');
    }

    const passwordHash = await argon2.hash(password, {
      type: argon2.argon2id,
    });

    try {
      const user = await this.prisma.user.create({
        data: {
          name,
          email,
          password: passwordHash,
        },
        select: {
          id: true,
          name: true,
          email: true,
          avatar: true,
          emailVerifiedAt: true,
          createdAt: true,
        },
      });

      this.logger.log(`User registered: ${user.id}`);
      return {
        success: true,
        message: 'Registration successful',
        data: user,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email or Password Invalid');
      }

      throw error;
    }
  }
}
