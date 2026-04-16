import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for get bank details endpoint
 */
export class BankDetailsResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Bank details retrieved successfully' })
  message: string;

  @ApiProperty({
    example: {
      bank_name: 'First Bank',
      account_number: '0123456789',
      account_name: 'BridgePay Ltd',
      reference: 'BP-REF-123456',
      amount: 2460000,
      currency: 'NGN',
      expires_at: '2023-12-31T23:59:59.999Z',
      instructions:
        'Please include the reference number in your transfer description. After completing the transfer, please confirm it using the confirm transfer endpoint.',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for get bank details endpoint
 */
export class BankDetailsError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to get bank details' })
  message: string;

  @ApiProperty({ example: 'PAYMENT_METHOD_INVALID' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Bank details are only available for bank transfer payment method',
    },
  })
  data: Record<string, any>;
}

/**
 * Get Bank Details API Response
 */
export class BankDetailsApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'GET',
    path: '/payment-requests/:id/bank-details',
    description: 'Get bank transfer details for making a payment',
    roles: ['USER'],
    permissions: ['VIEW_BANK_DETAILS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Bank details retrieved successfully',
    type: BankDetailsResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: BankDetailsError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: BankDetailsError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: BankDetailsError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: BankDetailsError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: BankDetailsError,
  });
}
