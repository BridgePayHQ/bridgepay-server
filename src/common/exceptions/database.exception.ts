import { HttpStatus } from '@nestjs/common';
import { BaseException } from './base.exception';
import { ErrorCodes } from './error-codes.enum';

export class DatabaseException extends BaseException {
  constructor(
    message: string,
    errorCode: ErrorCodes = ErrorCodes.DATABASE_ERROR,
    operation?: string,
    details?: Record<string, any>,
  ) {
    super(message, HttpStatus.INTERNAL_SERVER_ERROR, errorCode, {
      operation,
      ...details,
    });
  }
}
