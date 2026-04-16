import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for process refund endpoint
 */
export class ProcessRefundResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Refund processed successfully' })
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
      status: 'REFUNDED',
      payment_assistant_id: 'user_987654321',
      payment_verified: true,
      fx_rate: 1200,
      service_fee: 50,
      service_fee_type: 'PERCENTAGE',
      service_fee_value: 2.5,
      service_fee_currency: 'NGN',
      total_amount: 2050,
      total_amount_in_ngn: 2460000,
      meta: {
        refund_processed: true,
        refund_details: {
          refunded_at: '2023-12-31T10:30:15.000Z',
          refunded_by: 'user_987654321',
          refund_amount: 2460000,
          refund_reason:
            'Customer requested refund due to service unavailability',
          refund_transaction_id: 'tr_refund_123456789',
        },
      },
      created_at: '2023-12-30T10:15:30.000Z',
      updated_at: '2023-12-31T10:30:15.000Z',
      completed_at: '2023-12-30T15:20:45.000Z',
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for process refund endpoint
 */
export class ProcessRefundError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to process refund' })
  message: string;

  @ApiProperty({ example: 'INVALID_STATUS' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error:
        "Cannot refund payment request in 'PENDING' status. Status must be one of: COMPLETED, CONFIRMED, FAILED",
    },
  })
  data: Record<string, any>;
}

/**
 * Process Refund API Response
 */
export class ProcessRefundApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'POST',
    path: '/payment-requests/:id/refund',
    description: 'Process a refund for a completed payment request',
    roles: ['ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['PROCESS_REFUNDS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Refund processed successfully',
    type: ProcessRefundResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: ProcessRefundError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: ProcessRefundError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: ProcessRefundError,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: ProcessRefundError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: ProcessRefundError,
  });
}
