import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for confirm bank transfer endpoint
 */
export class ConfirmTransferResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Bank transfer confirmed successfully' })
  message: string;

  @ApiProperty({
    example: {
      id: 'pr_123456789',
      user_id: 'user_123456789',
      currency: 'USD',
      amount: 2000,
      amount_in_ngn: 2400000,
      website_name: 'Netflix',
      website_url: 'https://netflix.com',
      status: 'CONFIRMED',
      payment_method: 'bank_transfer',
      payment_assistant_id: 'user_987654321',
      payment_verified: false,
      bank_transfer_reference: 'BP-REF-123456',
      fx_rate: 1200,
      service_fee: 50,
      service_fee_type: 'PERCENTAGE',
      service_fee_value: 2.5,
      service_fee_currency: 'NGN',
      total_amount: 2050,
      total_amount_in_ngn: 2460000,
      meta: {
        transfer_confirmation: {
          confirmed_at: '2023-12-30T11:45:30.000Z',
          comments: 'Paid via bank transfer on mobile app',
        },
      },
      created_at: '2023-12-30T10:15:30.000Z',
      updated_at: '2023-12-30T11:45:30.000Z',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for confirm bank transfer endpoint
 */
export class ConfirmTransferError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to confirm bank transfer' })
  message: string;

  @ApiProperty({ example: 'INVALID_REFERENCE' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Invalid transfer reference',
    },
  })
  data: Record<string, any>;
}

/**
 * Confirm Transfer API Response
 */
export class ConfirmTransferApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'POST',
    path: '/payment-requests/:id/confirm-transfer',
    description: 'Confirm a bank transfer payment',
    roles: ['USER'],
    permissions: ['CONFIRM_PAYMENT'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Bank transfer confirmed successfully',
    type: ConfirmTransferResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: ConfirmTransferError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: ConfirmTransferError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: ConfirmTransferError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: ConfirmTransferError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: ConfirmTransferError,
  });
}
