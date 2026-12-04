import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export function configureFrontendCors(app: INestApplication): void {
  const frontendUrl = app.get(ConfigService).get<string>('FRONTEND_URL');
  if (frontendUrl) {
    app.enableCors({
      origin: [new URL(frontendUrl).origin],
      credentials: true,
    });
  }
}
