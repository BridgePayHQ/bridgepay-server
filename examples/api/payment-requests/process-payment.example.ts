import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for processing payment request endpoint
 */
export class ProcessPaymentResponseDto {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Payment processed successfully' })
  message: string;

  @ApiProperty({
    example: {
      paymentRequest: {
        id: 'pr_123456789',
        user_id: 'user_123456789',
        currency: 'USD',
        amount: 2000,
        amount_in_ngn: 2400000,
        website_name: 'Netflix',
        website_url: 'https://netflix.com',
        status: 'COMPLETED',
        payment_assistant_id: 'user_987654321',
        payment_verified: true,
        payment_verified_at: '2023-12-30T11:30:45.000Z',
        fx_rate: 1200,
        service_fee: 50,
        service_fee_type: 'PERCENTAGE',
        service_fee_value: 2.5,
        service_fee_currency: 'NGN',
        total_amount: 2050,
        total_amount_in_ngn: 2460000,
        transaction_id: 'tr_123456789',
        created_at: '2023-12-30T10:15:30.000Z',
        updated_at: '2023-12-30T11:30:45.000Z',
        completed_at: '2023-12-30T11:30:45.000Z',
      },
      transactionResult: {
        id: 'tr_123456789',
        reference: 'BP-TR-123456789',
        amount: 2050,
        currency: 'USD',
        status: 'success',
        provider: 'safehaven',
        provider_reference: 'SH-123456789',
        created_at: '2023-12-30T11:30:45.000Z',
      },
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for processing payment request endpoint
 */
export class ProcessPaymentErrorDto {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to process payment' })
  message: string;

  @ApiProperty({ example: 'PAYMENT_PROCESSING_ERROR' })
  error_code: string;

  @ApiProperty({
    example: {
      requestId: 'pr_123456789',
      error: 'Insufficient funds in provider account',
    },
  })
  data: Record<string, any>;
}

/**
 * Process Payment API Response
 */
export class ProcessPaymentApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'POST',
    path: '/payment-requests/:requestId/process',
    description: 'Process a payment for an approved payment request',
    roles: ['ADMIN', 'PAYMENT_ASSISTANT'],
    permissions: ['PROCESS_PAYMENTS'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Payment processed successfully',
    type: ProcessPaymentResponseDto,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: ProcessPaymentErrorDto,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Payment request not found',
    type: ProcessPaymentErrorDto,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: ProcessPaymentErrorDto,
  });

  /**
   * Forbidden Response
   */
  static Forbidden = ApiProperty({
    description: 'Insufficient permissions',
    type: ProcessPaymentErrorDto,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: ProcessPaymentErrorDto,
  });
}
