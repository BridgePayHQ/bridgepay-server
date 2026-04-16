import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for update payment method endpoint
 */
export class UpdatePaymentMethodResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment method updated successfully' })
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
      status: 'PENDING',
      payment_method: 'bank_transfer',
      payment_assistant_id: 'user_987654321',
      payment_verified: false,
      fx_rate: 1200,
      service_fee: 50,
      service_fee_type: 'PERCENTAGE',
      service_fee_value: 2.5,
      service_fee_currency: 'NGN',
      total_amount: 2050,
      total_amount_in_ngn: 2460000,
      created_at: '2023-12-30T10:15:30.000Z',
      updated_at: '2023-12-30T10:45:15.000Z',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for update payment method endpoint
 */
export class UpdatePaymentMethodError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to update payment method' })
  message: string;

  @ApiProperty({ example: 'PAYMENT_REQUEST_EXPIRED' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Payment request has expired',
    },
  })
  data: Record<string, any>;
}

/**
 * Update Payment Method API Response
 */
export class UpdatePaymentMethodApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'PATCH',
    path: '/payment-requests/:id/payment-method',
    description: 'Update the payment method for a payment request',
    roles: ['USER'],
    permissions: ['UPDATE_PAYMENT_REQUEST'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment method updated successfully',
    type: UpdatePaymentMethodResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: UpdatePaymentMethodError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: UpdatePaymentMethodError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: UpdatePaymentMethodError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: UpdatePaymentMethodError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: UpdatePaymentMethodError,
  });
}
