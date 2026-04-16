import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for get all payment requests endpoint
 */
export class GetPaymentRequestsResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment requests retrieved successfully' })
  message: string;

  @ApiProperty({
    example: [
      {
        id: 'pr_123456789',
        user_id: 'user_123456789',
        currency: 'USD',
        amount: 2000,
        amount_in_ngn: 2400000,
        website_name: 'Netflix',
        website_url: 'https://netflix.com',
        username: 'john.doe',
        status: 'PENDING',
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
        expires_at: '2023-12-31T23:59:59.999Z',
        created_at: '2023-12-30T10:15:30.000Z',
        updated_at: '2023-12-30T10:15:30.000Z',
      },
      {
        id: 'pr_987654321',
        user_id: 'user_123456789',
        currency: 'EUR',
        amount: 1500,
        amount_in_ngn: 1950000,
        website_name: 'Amazon Prime',
        website_url: 'https://amazon.com',
        username: 'john.doe',
        status: 'COMPLETED',
        payment_assistant_id: {
          id: 'user_456789123',
          first_name: 'Mike',
          last_name: 'Johnson',
          email: 'mike.johnson@example.com',
        },
        payment_verified: true,
        fx_rate: 1300,
        service_fee: 37.5,
        service_fee_type: 'PERCENTAGE',
        service_fee_value: 2.5,
        service_fee_currency: 'NGN',
        total_amount: 1537.5,
        total_amount_in_ngn: 1998750,
        expires_at: '2023-11-30T23:59:59.999Z',
        created_at: '2023-11-29T14:20:15.000Z',
        updated_at: '2023-11-29T15:30:45.000Z',
        completed_at: '2023-11-29T15:30:45.000Z',
      },
    ],
  })
  data: Record<string, any>[];

  @ApiProperty({
    example: {
      total: 2,
      page: 1,
      limit: 10,
      totalPages: 1,
    },
  })
  pagination?: Record<string, any>;
}

/**
 * Example error response for get all payment requests endpoint
 */
export class GetPaymentRequestsError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to get payment requests' })
  message: string;

  @ApiProperty({ example: 'INTERNAL_SERVER_ERROR' })
  error_code: string;

  @ApiProperty({ example: {} })
  data: Record<string, any>;
}

/**
 * Get Payment Requests API Response
 */
export class GetPaymentRequestsApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'GET',
    path: '/payment-requests',
    description: 'Get paginated list of payment requests',
    roles: ['USER', 'ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['VIEW_TRANSACTIONS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment requests retrieved successfully',
    type: GetPaymentRequestsResponse,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: GetPaymentRequestsError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: GetPaymentRequestsError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: GetPaymentRequestsError,
  });
}
