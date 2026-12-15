import { IsOptional, IsEnum } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { TransactionFiltersDto } from '../../users/dtos/transactions-filter.dto';
import { TransactionMode } from '../../transactions/schemas/transaction.schema';
import { BillType } from '../../bills/bills.util';

export enum PlatformTransactionSection {
  BANK_TRANSFERS = 'bank_transfers',
  PAYMENT_REQUESTS = 'payment_requests',
  CARD_PAYMENTS = 'card_payments',
  /** Airtime, data, cable TV and electricity paid from the personal app. */
  BILLS = 'bills',
}

export enum TransferTypeFilter {
  NIP = 'nip',
  BOOK = 'book',
}

export class PlatformTransactionFiltersDto extends TransactionFiltersDto {
  @ApiPropertyOptional({
    description: 'Section of platform transactions to fetch',
    enum: PlatformTransactionSection,
    default: PlatformTransactionSection.BANK_TRANSFERS,
  })
  @IsOptional()
  @IsEnum(PlatformTransactionSection)
  section?: PlatformTransactionSection = PlatformTransactionSection.BANK_TRANSFERS;

  @ApiPropertyOptional({
    description: 'Filter by transfer type (nip or book)',
    enum: TransferTypeFilter,
  })
  @IsOptional()
  @IsEnum(TransferTypeFilter)
  transfer_type?: TransferTypeFilter;

  @ApiPropertyOptional({
    description: 'Filter by transaction mode (CREDIT or DEBIT)',
    enum: TransactionMode,
  })
  @IsOptional()
  @IsEnum(TransactionMode)
  mode?: TransactionMode;

  @ApiPropertyOptional({
    description: 'Bills only: airtime, data, cable or electricity',
    enum: BillType,
  })
  @IsOptional()
  @IsEnum(BillType)
  bill_type?: BillType;
}
