import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ACCESS_COOKIE, REFRESH_COOKIE } from '../modules/auth/auth-cookies';

export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Chatly API')
    .setDescription(
      'REST API for authentication, user discovery, conversations, message history and resync, media, notifications, and service health. Real-time chat uses the Socket.IO /chat namespace.',
    )
    .setVersion('1.0.0')
    .addCookieAuth(ACCESS_COOKIE, { type: 'apiKey' }, ACCESS_COOKIE)
    .addCookieAuth(REFRESH_COOKIE, { type: 'apiKey' }, REFRESH_COOKIE)
    .build();

  const documentFactory = () => SwaggerModule.createDocument(app, config);

  SwaggerModule.setup('docs', app, documentFactory);
}
