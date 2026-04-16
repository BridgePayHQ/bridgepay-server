import { HttpStatus } from '@nestjs/common';
import { BaseException } from './base.exception';
import { ErrorCodes } from './error-codes.enum';

export class AuthException extends BaseException {
  constructor(
    message: string,
    errorCode: ErrorCodes = ErrorCodes.UNAUTHORIZED,
    details?: Record<string, any>,
  ) {
    super(message, HttpStatus.UNAUTHORIZED, errorCode, details);
  }
}
