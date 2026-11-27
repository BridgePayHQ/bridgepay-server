import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsBoolean,
  IsEnum,
  MaxLength,
  Min,
  Matches,
  ValidateIf,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '@common/dtos/pagination.dto';
import {
  PaymentRequestStatus,
  FundingMethod,
} from '../schemas/payment-request.schema';

export class CreatePaymentRequestDto {
  @ApiProperty({ example: 50, description: 'Amount to pay in the target currency' })
  @IsNumber()
  @Min(0.01)
  @Type(() => Number)
  target_amount: number;

  @ApiProperty({ example: 'USD', description: 'Currency code (USD, CAD, EUR, GBP)' })
  @IsString()
  @IsNotEmpty()
  target_currency: string;

  @ApiProperty({ example: 'Netflix', description: 'Name of the website or service' })
  @IsString()
  @IsNotEmpty()
  website_name: string;

  @ApiProperty({ example: 'https://netflix.com/checkout', description: 'Website URL or checkout session link' })
  @IsString()
  @IsNotEmpty()
  website_url: string;

  @ApiPropertyOptional({ example: false, description: 'True if the URL is a checkout session link that bypasses login credentials' })
  @IsOptional()
  @IsBoolean()
  is_checkout_session?: boolean;

  @ApiPropertyOptional({ example: 'user@example.com', description: 'Website username (not required when is_checkout_session is true)' })
  @IsOptional()
  @IsString()
  username?: string;

  @ApiPropertyOptional({ example: 'password123', description: 'Website password (not required when is_checkout_session is true). Stored AES-256 encrypted.' })
  @IsOptional()
  @IsString()
  password?: string;

  @ApiPropertyOptional({ example: 'Please use the annual plan option', description: 'Additional instructions for the payment assistant' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comments?: string;
}

export class FundPaymentRequestDto {
  @ApiProperty({ enum: FundingMethod, example: FundingMethod.WALLET, description: 'How to fund this payment request' })
  @IsEnum(FundingMethod)
  funding_method: FundingMethod;

  @ApiPropertyOptional({
    example: '1234',
    description: 'Transaction PIN (4–6 digits). Required to pay from the wallet; not used for BANK_TRANSFER.',
  })
  @ValidateIf((o: FundPaymentRequestDto) => o.funding_method === FundingMethod.WALLET || o.pin !== undefined)
  @IsString({ message: 'Enter your transaction PIN to pay from your wallet.' })
  @Matches(/^\d{4,6}$/, { message: 'PIN must be 4 to 6 digits' })
  pin?: string;
}

export class QueryPaymentRequestsDto extends PaginationDto {
  @ApiPropertyOptional({ enum: PaymentRequestStatus, description: 'Filter by request status' })
  @IsOptional()
  @IsEnum(PaymentRequestStatus)
  status?: PaymentRequestStatus;
}
