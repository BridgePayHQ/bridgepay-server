import {
  ExceptionFilter,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { Response, Request } from 'express';
// import { SentryExceptionCaptured } from '@sentry/nestjs';
// import * as Sentry from '@sentry/nestjs';
import { ErrorResponse } from './error-response.interface';
import { ErrorCodes } from './error-codes.enum';
import { ConfigService } from '@nestjs/config';

interface HttpExceptionResponse {
  message: string | string[];
  code?: ErrorCodes;
  timestamp?: string;
  details?: Record<string, unknown>;
}

/**
 * Global exception filter that catches all unhandled exceptions
 * and returns a consistent ErrorResponse shape.
 *
 * Register in main.ts:
 *   app.useGlobalFilters(new AppExceptionFilter(app.get(ConfigService)));
 */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(AppExceptionFilter.name);

  constructor(private readonly configService: ConfigService) {}

  // @SentryExceptionCaptured()
  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const exceptionObj =
      exception instanceof Error ? exception : new Error(String(exception));

    this.logger.error(exceptionObj.message, exceptionObj.stack);

    // Manually push the error to Sentry to guarantee it gets recorded
    // Sentry.captureException(exceptionObj);

    let errorResponse: ErrorResponse;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const exceptionResponse =
        exception.getResponse() as HttpExceptionResponse;

      errorResponse = {
        statusCode: status,
        code: exceptionResponse.code ?? this.mapHttpStatusToErrorCode(status),
        message: Array.isArray(exceptionResponse.message)
          ? 'Validation failed'
          : exceptionResponse.message || exception.message,
        timestamp: exceptionResponse.timestamp ?? new Date().toISOString(),
        path: request.url,
        details: exceptionResponse.details,
      };

      // Reshape validation pipe arrays into a details object
      if (
        (status as HttpStatus) === HttpStatus.BAD_REQUEST &&
        Array.isArray(exceptionResponse.message)
      ) {
        errorResponse.details = {
          validationErrors: exceptionResponse.message,
        };
      }
    } else {
      // Unknown / unexpected errors
      errorResponse = {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        code: ErrorCodes.UNEXPECTED_ERROR,
        message: 'Internal server error',
        timestamp: new Date().toISOString(),
        path: request.url,
      };
    }

    // Include stack trace in development only
    const nodeEnv = this.configService.get<string>('NODE_ENV');
    if (nodeEnv === 'development') {
      errorResponse.stack = exceptionObj.stack;
    }

    const { message, ...data } = errorResponse;

    response.status(errorResponse.statusCode).json({
      status: 'error',
      message: message,
      data: data,
    });
  }

  private mapHttpStatusToErrorCode(status: HttpStatus): ErrorCodes {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return ErrorCodes.VALIDATION_ERROR;
      case HttpStatus.UNAUTHORIZED:
        return ErrorCodes.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCodes.INSUFFICIENT_PERMISSIONS;
      case HttpStatus.NOT_FOUND:
        return ErrorCodes.RESOURCE_NOT_FOUND;
      case HttpStatus.CONFLICT:
        return ErrorCodes.RESOURCE_CONFLICT;
      default:
        return ErrorCodes.UNEXPECTED_ERROR;
    }
  }
}
