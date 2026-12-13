import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    const exceptionResponse =
      exception instanceof HttpException ? exception.getResponse() : null;
    const code =
      status < 500 &&
      exceptionResponse !== null &&
      typeof exceptionResponse === 'object' &&
      'code' in exceptionResponse &&
      typeof exceptionResponse.code === 'string'
        ? exceptionResponse.code
        : undefined;

    let message: string | string[] = 'Internal server error';

    if (
      status === Number(HttpStatus.TOO_MANY_REQUESTS) &&
      exceptionResponse &&
      typeof exceptionResponse === 'object' &&
      'retryAfter' in exceptionResponse &&
      typeof exceptionResponse.retryAfter === 'number' &&
      Number.isSafeInteger(exceptionResponse.retryAfter) &&
      exceptionResponse.retryAfter > 0
    ) {
      response.setHeader('Retry-After', String(exceptionResponse.retryAfter));
    }

    if (status < 500) {
      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (
        exceptionResponse &&
        typeof exceptionResponse === 'object' &&
        'message' in exceptionResponse
      ) {
        message = exceptionResponse.message as string | string[];
      }
    }

    if (status >= 500) {
      // Dependency errors and their stacks may contain credentials or query values.
      this.logger.error(`${request.method} ${request.path} - ${status}`);
    }

    response.status(status).json({
      success: false,
      statusCode: status,
      ...(code !== undefined && { code }),
      message,
      timestamp: new Date().toISOString(),
      path: request.path,
    });
  }
}
