import { HttpStatus } from '@nestjs/common';
import { BaseException } from './base.exception';
import { ErrorCodes } from './error-codes.enum';

export class ProviderException extends BaseException {
  constructor(
    message: string,
    errorCode: ErrorCodes = ErrorCodes.PROVIDER_ERROR,
    provider?: string,
    functionName?: string,
    details?: Record<string, any>,
  ) {
    super(message, HttpStatus.BAD_GATEWAY, errorCode, {
      provider,
      functionName,
      ...details,
    });
  }
}
