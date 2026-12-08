import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import * as cookieParser from 'cookie-parser';
import { Logger } from 'nestjs-pino';
import { Server } from 'node:http';
import { AppModule } from './app.module';
import { HttpExceptionFilter } from './common/filters/http-exception.filter';
import { configureFrontendCors } from './config/cors.config';
import { setupSwagger } from './config/swagger.config';
import { configureRedisSocketAdapter } from './infrastructure/redis/redis-socket.adapter';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    bufferLogs: true,
  });
  const configService = app.get(ConfigService);
  const port = configService.getOrThrow<number>('PORT', 3001);
  const nodeEnv = configService.getOrThrow<string>('NODE_ENV', 'development');
  const trustedProxy = configService.get<string>('TRUST_PROXY')?.trim();
  if (trustedProxy) app.set('trust proxy', trustedProxy);

  app.useLogger(app.get(Logger));
  app.useGlobalPipes(new ValidationPipe());
  app.useGlobalFilters(new HttpExceptionFilter());
  app.enableShutdownHooks();
  app.use(cookieParser());
  configureFrontendCors(app);
  await configureRedisSocketAdapter(app);
  const server: unknown = app.getHttpServer();
  if (server instanceof Server) {
    server.headersTimeout = 15000;
    server.requestTimeout = 60000;
  }

  if (nodeEnv !== 'production') {
    setupSwagger(app);
  }

  await app.listen(port);
}
void bootstrap();
