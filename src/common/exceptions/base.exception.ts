import { HttpException } from '@nestjs/common';
import { ErrorCodes } from './error-codes.enum';

/**
 * Base exception class that all custom exceptions should extend.
 * Provides consistent error structure with application-specific error codes.
 */
export class BaseException extends HttpException {
  constructor(
    message: string,
    statusCode: number,
    public readonly errorCode: ErrorCodes,
    public readonly details?: Record<string, any>,
  ) {
    super(
      {
        message,
        statusCode,
        code: errorCode,
        timestamp: new Date().toISOString(),
        details,
      },
      statusCode,
    );
  }
}
