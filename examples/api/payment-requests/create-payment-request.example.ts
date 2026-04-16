import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for create payment request endpoint
 */
export class CreatePaymentRequestResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment request created successfully' })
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
      payment_assistant_id: 'user_987654321',
      payment_verified: false,
      fx_rate: 1200,
      service_fee: 50,
      service_fee_type: 'PERCENTAGE',
      service_fee_value: 2.5,
      service_fee_currency: 'NGN',
      total_amount: 2050,
      total_amount_in_ngn: 2460000,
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
 * Example error response for create payment request endpoint
 */
export class CreatePaymentRequestError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to create payment request' })
  message: string;

  @ApiProperty({ example: 'INTERNAL_SERVER_ERROR' })
  error_code: string;

  @ApiProperty({
    example: {
      currency: 'USD',
      amount: 2000,
      website_name: 'Netflix',
      website_url: 'https://netflix.com',
    },
  })
  data: Record<string, any>;
}

/**
 * Create Payment Request API Response
 */
export class CreatePaymentRequestApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'POST',
    path: '/payment-requests',
    description:
      'Create a new payment request for a website or service payment',
    roles: ['USER'],
    permissions: ['CREATE_PAYMENT_REQUEST'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment request created successfully',
    type: CreatePaymentRequestResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: CreatePaymentRequestError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: CreatePaymentRequestError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: CreatePaymentRequestError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: CreatePaymentRequestError,
  });
}
