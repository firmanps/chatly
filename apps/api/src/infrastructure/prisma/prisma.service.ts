import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from 'src/generated/prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  constructor(configService: ConfigService) {
    const connectionString = configService.getOrThrow<string>('DATABASE_URL');
    const max = Number(configService.getOrThrow<number>('DB_POOL_MAX'));
    const idleTimeoutMillis = Number(
      configService.getOrThrow<number>('DB_POOL_IDLE_TIMEOUT'),
    );
    const connectionTimeoutMillis = Number(
      configService.getOrThrow<number>('DB_POOL_CONNECTION_TIMEOUT'),
    );

    const adapter = new PrismaPg({
      connectionString,
      max,
      idleTimeoutMillis,
      connectionTimeoutMillis,
      application_name: 'chatly-api',
    });

    super({ adapter });
  }

  async onModuleInit() {
    await this.$connect();
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
