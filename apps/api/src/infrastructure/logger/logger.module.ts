import { Global, Module } from '@nestjs/common';
import { LoggerModule as PinoLoggerModule } from 'nestjs-pino';

@Global()
@Module({
  imports: [
    PinoLoggerModule.forRoot({
      pinoHttp: {
        redact: [
          'req.headers.cookie',
          'req.headers.authorization',
          'req.query',
          'req.url',
          'res.headers["set-cookie"]',
          'res.headers.location',
        ],
        transport: {
          target: 'pino-pretty',
        },
      },
    }),
  ],
  exports: [PinoLoggerModule],
})
export class LoggerModule {}
