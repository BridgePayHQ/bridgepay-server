import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  Min,
  Length,
  Matches,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ACCOUNT_NUMBER_PATTERN } from '../../../common/constants/patterns';

export class BankSuggestionsDto {
  @ApiProperty({ example: '0123456789', description: '10-digit account number' })
  @IsString()
  @Matches(ACCOUNT_NUMBER_PATTERN, { message: 'account_number must be 10 digits' })
  account_number: string;
}

export class ResolveRecipientDto {
  @ApiProperty({
    example: 'john@example.com',
    description: 'Email, username (with or without @), or account number (internal)',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiPropertyOptional({ example: '000013', description: 'Bank code for NIP transfer' })
  @IsOptional()
  @IsString()
  bank_code?: string;
}

export class InitiateTransferDto {
  @ApiProperty({
    example: 'john@example.com',
    description: 'Recipient identifier (email/username for internal, account number for external)',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiPropertyOptional({ example: '000013', description: 'Bank code for external transfer' })
  @IsOptional()
  @IsString()
  bank_code?: string;

  @ApiPropertyOptional({ description: 'Session ID from name enquiry (required for external)' })
  @IsOptional()
  @IsString()
  session_id?: string;

  @ApiProperty({ example: 500, description: 'Amount in Naira' })
  @IsNumber()
  @Min(1)
  amount: number;

  @ApiPropertyOptional({ example: 'Lunch money' })
  @IsOptional()
  @IsString()
  remark?: string;

  @ApiPropertyOptional({ example: 'JOHN DOE', description: 'Recipient name from resolve step (external transfers)' })
  @IsOptional()
  @IsString()
  recipient_name?: string;

  @ApiPropertyOptional({ example: 'Safe Haven MFB', description: 'Human-readable bank name from resolve step (external transfers)' })
  @IsOptional()
  @IsString()
  bank_name?: string;
}

export class ConfirmTransferDto {
  @ApiProperty({ example: '1234', description: 'Transaction PIN (4–6 digits)' })
  @IsString()
  @IsNotEmpty()
  @Length(4, 6)
  pin: string;
}
