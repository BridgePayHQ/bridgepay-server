import { ApiProperty } from '@nestjs/swagger';

/**
 * Example successful response for wallet balance check endpoint
 */
export class WalletBalanceResponse {
  @ApiProperty({ example: true })
  success: boolean;

  @ApiProperty({ example: 'Wallet balance retrieved successfully' })
  message: string;

  @ApiProperty({
    example: {
      balance: 5000000,
      currency: 'NGN',
      sufficient: true,
      minimum_required: 2460000,
    },
  })
  data: Record<string, any>;
}

/**
 * Example error response for wallet balance check endpoint
 */
export class WalletBalanceError {
  @ApiProperty({ example: false })
  success: boolean;

  @ApiProperty({ example: 'Failed to check wallet balance' })
  message: string;

  @ApiProperty({ example: 'WALLET_NOT_FOUND' })
  error_code: string;

  @ApiProperty({
    example: {
      userId: 'user_123456789',
      error: 'Wallet not found',
    },
  })
  data: Record<string, any>;
}

/**
 * Wallet Balance API Response
 */
export class WalletBalanceApiResponse {
  /**
   * Endpoint Information
   */
  static Endpoint = {
    method: 'GET',
    path: '/payment-requests/wallet-balance',
    description: 'Check wallet balance for a payment amount',
    roles: ['USER'],
    permissions: ['VIEW_WALLET'],
  };

  /**
   * Success Response
   */
  static Success = ApiProperty({
    description: 'Wallet balance retrieved successfully',
    type: WalletBalanceResponse,
  });

  /**
   * Bad Request Response
   */
  static BadRequest = ApiProperty({
    description: 'Invalid request data',
    type: WalletBalanceError,
  });

  /**
   * Not Found Response
   */
  static NotFound = ApiProperty({
    description: 'Wallet not found',
    type: WalletBalanceError,
  });

  /**
   * Unauthorized Response
   */
  static Unauthorized = ApiProperty({
    description: 'Unauthorized access',
    type: WalletBalanceError,
  });

  /**
   * Internal Server Error
   */
  static InternalError = ApiProperty({
    description: 'Internal server error',
    type: WalletBalanceError,
  });
}
