import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for get single payment request endpoint
 */
export class GetPaymentRequestResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment request retrieved successfully' })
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
      username: 'john.doe',
      password: 'password123',
      comment: 'Monthly subscription payment',
      status: 'PENDING',
      payment_method: 'bank_transfer',
      payment_assistant_id: {
        id: 'user_987654321',
        first_name: 'Jane',
        last_name: 'Smith',
        email: 'jane.smith@example.com',
      },
      payment_verified: false,
      fx_rate: 1200,
      service_fee: 50,
      service_fee_type: 'PERCENTAGE',
      service_fee_value: 2.5,
      service_fee_currency: 'NGN',
      total_amount: 2050,
      total_amount_in_ngn: 2460000,
      bank_transfer_reference: 'BPR-123456789',
      transaction_id: {
        reference: 'TR123456789',
        amount: 2050,
        status: 'PENDING',
      },
      ip_address: '192.168.1.1',
      user_agent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      location_data: {
        country: 'Nigeria',
        city: 'Lagos',
        region: 'Lagos',
        latitude: 6.5244,
        longitude: 3.3792,
      },
      expires_at: '2023-12-31T23:59:59.999Z',
      created_at: '2023-12-30T10:15:30.000Z',
      updated_at: '2023-12-30T10:15:30.000Z',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for get single payment request endpoint
 */
export class GetPaymentRequestError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to get payment request' })
  message: string;

  @ApiProperty({ example: 'NOT_FOUND' })
  error_code: string;

  @ApiProperty({ example: {} })
  data: Record<string, any>;
}

/**
 * Get Payment Request API Response
 */
export class GetPaymentRequestApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'GET',
    path: '/payment-requests/:requestId',
    description: 'Get details of a specific payment request',
    roles: ['USER', 'ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['VIEW_TRANSACTIONS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment request retrieved successfully',
    type: GetPaymentRequestResponse,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: GetPaymentRequestError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: GetPaymentRequestError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: GetPaymentRequestError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: GetPaymentRequestError,
  });
}
