import { ErrorCodes } from './error-codes.enum';

/**
 * Standardized error response interface used across the application.
 * The global AppExceptionFilter produces responses matching this shape.
 */
export interface ErrorResponse {
  /** HTTP status code */
  statusCode: number;

  /** Application-specific error code from ErrorCodes enum */
  code: ErrorCodes;

  /** Human-readable error message */
  message: string;

  /** Timestamp when the error occurred */
  timestamp: string;

  /** Request path that caused the error */
  path: string;

  /** Provider name if error is provider-related */
  provider?: string;

  /** Function name if error occurred during a specific operation */
  functionName?: string;

  /** Additional error details or validation errors */
  details?: Record<string, any>;

  /** Stack trace (only included in development) */
  stack?: string;
}
