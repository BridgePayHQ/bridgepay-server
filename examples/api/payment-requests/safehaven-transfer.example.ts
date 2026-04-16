import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for SafeHaven transfer endpoint
 */
export class SafeHavenTransferResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Transfer initiated successfully' })
  message: string;

  @ApiProperty({
    example: {
      transfer: {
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
      },
      payment_request: {
        id: 'pr_123456789',
        status: 'COMPLETED',
        transaction_id: 'sh_transfer_123456789',
        updated_at: '2023-12-30T11:30:45.000Z',
        completed_at: '2023-12-30T11:30:45.000Z',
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
 * Example error response for SafeHaven transfer endpoint
 */
export class SafeHavenTransferError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to initiate transfer' })
  message: string;

  @ApiProperty({ example: 'PROVIDER_ERROR' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Account name verification failed',
    },
  })
  data: Record<string, any>;
}

/**
 * SafeHaven Transfer API Response
 */
export class SafeHavenTransferApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'POST',
    path: '/payment-requests/:id/safehaven-transfer',
    description: 'Process a payment using SafeHaven transfer',
    roles: ['ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['PROCESS_PAYMENTS', 'USE_PAYMENT_PROVIDERS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Transfer initiated successfully',
    type: SafeHavenTransferResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: SafeHavenTransferError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: SafeHavenTransferError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: SafeHavenTransferError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: SafeHavenTransferError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: SafeHavenTransferError,
  });
}
