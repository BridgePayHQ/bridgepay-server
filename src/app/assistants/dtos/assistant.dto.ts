import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsEnum,
  IsBoolean,
  Min,
  Length,
  IsNumberString,
} from 'class-validator';
import { PaginationDto } from '@common/dtos/pagination.dto';

export class ResolveAccountDto {
  @ApiProperty({ example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  account_number: string;

  @ApiProperty({ example: '058' })
  @IsString()
  @IsNotEmpty()
  bank_code: string;
}

export class InitiateWithdrawalDto {
  @ApiProperty({ example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  account_number: string;

  @ApiProperty({ example: '058' })
  @IsString()
  @IsNotEmpty()
  bank_code: string;

  @ApiProperty({ description: 'session_id from /resolve step' })
  @IsString()
  @IsNotEmpty()
  session_id: string;

  @ApiProperty({ example: 'John Doe' })
  @IsString()
  @IsNotEmpty()
  recipient_name: string;

  @ApiProperty({ example: 'GTBank' })
  @IsString()
  @IsNotEmpty()
  bank_name: string;

  @ApiProperty({ example: 5000, description: 'Amount in Naira' })
  @IsNumber()
  @Min(100)
  amount: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  narration?: string;
}

export class ConfirmWithdrawalDto {
  @ApiProperty({ example: '1234', description: '4-digit transaction PIN' })
  @IsString()
  @IsNotEmpty()
  @IsNumberString()
  @Length(4, 4)
  pin: string;
}

export class AddCardDto {
  @ApiProperty({ example: '411111', description: 'First 6 digits (BIN)' })
  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  first_6: string;

  @ApiProperty({ example: '1111', description: 'Last 4 digits' })
  @IsString()
  @IsNotEmpty()
  @Length(4, 4)
  last_4: string;

  @ApiProperty({ example: 'ALABI ABDULHAFEEZ' })
  @IsString()
  @IsNotEmpty()
  cardholder_name: string;

  @ApiProperty({ example: '01', description: 'Expiry month (01–12)' })
  @IsString()
  @IsNotEmpty()
  @Length(2, 2)
  expiry_month: string;

  @ApiProperty({ example: '29', description: 'Last 2 digits of expiry year' })
  @IsString()
  @IsNotEmpty()
  @Length(2, 2)
  expiry_year: string;

  @ApiProperty({ enum: ['visa', 'mastercard', 'amex', 'other'] })
  @IsEnum(['visa', 'mastercard', 'amex', 'other'])
  card_brand: string;

  @ApiProperty({ enum: ['bank', 'virtual'] })
  @IsEnum(['bank', 'virtual'])
  card_type: string;

  @ApiProperty({ example: 'Access Bank', required: false })
  @IsOptional()
  @IsString()
  bank_name?: string;

  @ApiProperty({ example: 'My USD card', required: false })
  @IsOptional()
  @IsString()
  nickname?: string;
}

export class UpdateOnlineStatusDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  is_online: boolean;
}

// ─── Commissions & Payouts ────────────────────────────────────────────────────

export class SavePayoutAccountDto {
  @ApiProperty({ example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  @Length(10, 10)
  account_number: string;

  @ApiProperty({ example: 'JOHN DOE' })
  @IsString()
  @IsNotEmpty()
  account_name: string;

  @ApiProperty({ example: 'Providus Bank' })
  @IsString()
  @IsNotEmpty()
  bank_name: string;

  @ApiProperty({ example: '101' })
  @IsString()
  @IsNotEmpty()
  bank_code: string;
}

export class CommissionsQueryDto extends PaginationDto {
  @ApiPropertyOptional({ enum: ['PENDING', 'COMPLETED', 'FAILED'] })
  @IsOptional()
  @IsString()
  status?: string;
}

export class InitiateCommissionWithdrawalDto {
  @ApiProperty({ example: 5000, description: 'Amount in Naira (min ₦100)' })
  @IsNumber()
  @Min(100)
  amount: number;
}
