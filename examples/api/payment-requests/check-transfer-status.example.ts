import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for check transfer status endpoint
 */
export class CheckTransferStatusResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Transfer status retrieved successfully' })
  message: string;

  @ApiProperty({
    example: {
      id: 'sh_transfer_123456789',
      reference: 'SH-REF-123456789',
      amount: 2460000,
      currency: 'NGN',
      status: 'success',
      account_number: '0123456789',
      bank_code: '058',
      bank_name: 'Guaranty Trust Bank',
      account_name: 'John Doe',
      narration: 'Payment for Netflix - Ref: pr_123456789',
      fee: 10000,
      created_at: '2023-12-30T11:30:45.000Z',
      updated_at: '2023-12-30T11:32:15.000Z',
      payment_request: {
        id: 'pr_123456789',
        status: 'COMPLETED',
        provider_details: {
          name: 'safehaven',
          transaction_id: 'sh_transfer_123456789',
          status: 'success',
        },
      },
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for check transfer status endpoint
 */
export class CheckTransferStatusError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to check transfer status' })
  message: string;

  @ApiProperty({ example: 'PROVIDER_ERROR' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      transactionId: 'sh_transfer_123456789',
      error: 'Provider API unavailable',
    },
  })
  data: Record<string, any>;
}

/**
 * Check Transfer Status API Response
 */
export class CheckTransferStatusApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'GET',
    path: '/payment-requests/:id/transfer-status/:transactionId',
    description: 'Check the status of a payment transfer',
    roles: ['ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['VIEW_TRANSFERS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Transfer status retrieved successfully',
    type: CheckTransferStatusResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: CheckTransferStatusError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request or transaction not found',
    type: CheckTransferStatusError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: CheckTransferStatusError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: CheckTransferStatusError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: CheckTransferStatusError,
  });
}
