import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for cancel payment request endpoint
 */
export class CancelPaymentRequestResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment request cancelled successfully' })
  message: string;

  @ApiProperty({
    example: {
      message: 'Payment request cancelled successfully',
      id: 'pr_123456789',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for cancel payment request endpoint
 */
export class CancelPaymentRequestError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to cancel payment request' })
  message: string;

  @ApiProperty({ example: 'INVALID_STATUS' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Cannot cancel request in COMPLETED status',
    },
  })
  data: Record<string, any>;
}

/**
 * Cancel Payment Request API Response
 */
export class CancelPaymentRequestApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'DELETE',
    path: '/payment-requests/:id',
    description: 'Cancel a pending payment request',
    roles: ['USER'],
    permissions: ['CANCEL_PAYMENT_REQUEST'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment request cancelled successfully',
    type: CancelPaymentRequestResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: CancelPaymentRequestError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: CancelPaymentRequestError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: CancelPaymentRequestError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: CancelPaymentRequestError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: CancelPaymentRequestError,
  });
}
