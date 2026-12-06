import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Response } from 'express';
import { CommonResponse } from '../dto/common-response.dto';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    let status: number = HttpStatus.INTERNAL_SERVER_ERROR;
    let message = 'Internal server error';
    let details: unknown = undefined;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const excResponse = exception.getResponse();

      if (typeof excResponse === 'string') {
        message = excResponse;
      } else if (typeof excResponse === 'object' && excResponse !== null) {
        const body = excResponse as Record<string, unknown>;
        if ('message' in body) {
          const mb = body.message;
          message = Array.isArray(mb) ? mb.join(', ') : String(mb);
        } else if ('error' in body) {
          message = String(body.error);
        } else {
          message = JSON.stringify(body);
        }
        details = body;
      }
    }
    // Anything else is unexpected: its message and stack can reveal queries,
    // paths, and library internals, so they are only logged, never sent.

    // Server faults get the stack; client errors (bad input, no session) are
    // expected traffic and would otherwise flood the error log.
    if (status >= 500) {
      this.logger.error(
        `Status ${status} Error: ${message}`,
        exception instanceof Error ? exception.stack : undefined,
      );
    } else {
      this.logger.warn(`Status ${status}: ${message}`);
    }

    const payload = new CommonResponse(false, status, message, details);

    response.status(status).json(payload);
  }
}
