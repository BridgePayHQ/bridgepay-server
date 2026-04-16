import { HttpStatus } from '@nestjs/common';
import { BaseException } from './base.exception';
import { ErrorCodes } from './error-codes.enum';

export class ValidationException extends BaseException {
  constructor(
    message: string,
    validationErrors: Record<string, string[]>,
    errorCode: ErrorCodes = ErrorCodes.VALIDATION_ERROR,
  ) {
    super(message, HttpStatus.BAD_REQUEST, errorCode, { validationErrors });
  }
}
