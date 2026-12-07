import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';

@ApiTags('health')
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  @Get('live')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'HTTP process is running' })
  live() {
    return { success: true };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  @ApiOkResponse({ description: 'PostgreSQL and Redis are available' })
  @ApiServiceUnavailableResponse({
    description: 'A required dependency is unavailable',
  })
  async ready() {
    try {
      const [, pong] = await Promise.all([
        this.prisma.$queryRaw`SELECT 1`,
        this.redis.ping(),
      ]);
      if (pong !== 'PONG') throw new Error('Unexpected Redis response');
    } catch {
      throw new ServiceUnavailableException();
    }
    return { success: true };
  }
}
