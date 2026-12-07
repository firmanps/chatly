import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import type { Params } from 'nestjs-pino';
import type { AccessPrincipal } from '../../modules/auth/services/session.service';

function requestLog(
  req: IncomingMessage,
  res: ServerResponse,
  { responseTime }: { responseTime: number },
) {
  const request = req as Request & {
    user?: AccessPrincipal;
  };

  const path = (request.originalUrl ?? request.url)?.split(/[?#]/, 1)[0];

  return {
    userId: request.user?.profile.id ?? null,
    sessionId: request.user?.sessionId ?? null,
    req: {
      method: request.method ?? null,
      url: path ?? null,
      ip: request.ip ?? request.socket.remoteAddress ?? null,
      userAgent: request.headers['user-agent'] ?? null,
    },
    res: {
      statusCode: res.statusCode,
    },
    responseTime,
  };
}

export function loggerConfig(config: ConfigService): Params {
  return {
    pinoHttp: {
      base: {
        service: 'chatly-api',
        environment: config.get<string>('NODE_ENV') || 'development',
      },

      genReqId: () => randomUUID(),

      customAttributeKeys: {
        reqId: 'requestId',
      },

      quietReqLogger: true,
      quietResLogger: true,
      wrapSerializers: false,

      customSuccessObject: requestLog,

      customErrorObject: (req, res, _error, log: { responseTime: number }) =>
        requestLog(req, res, log),

      customLogLevel: (_req, res, error) => {
        if (error || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';

        return 'info';
      },
    },
  };
}
