import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsDateString } from 'class-validator';
import type { FilterQuery } from 'mongoose';
import {
  TransactionType,
  type TransactionDocument,
} from '../../transactions/schemas/transaction.schema';
import { BillType } from '../../bills/bills.util';
import { TransactionStatus } from '@common/schemas/status.schema';
import { PaginationDto } from '@common/dtos/pagination.dto';

export enum TransactionCategory {
  BANK_TRANSFER = 'bank_transfer',
  PAYMENT_REQUEST = 'payment_request',
  /** Every bill payment. */
  BILLS = 'bills',
  /** One kind of bill (meta.bill_type). */
  AIRTIME = 'airtime',
  DATA = 'data',
  ELECTRICITY = 'electricity',
  CABLE = 'cable',
}

/** The bill categories, by the BillType each one keeps. */
const BILL_TYPE_BY_CATEGORY: Partial<Record<TransactionCategory, BillType>> = {
  [TransactionCategory.AIRTIME]: BillType.AIRTIME,
  [TransactionCategory.DATA]: BillType.DATA,
  [TransactionCategory.ELECTRICITY]: BillType.ELECTRICITY,
  [TransactionCategory.CABLE]: BillType.CABLE,
};

/**
 * The transaction query for a category, shared by the list and its In/Out
 * metrics so both always count the same rows. A bill's kind (airtime, data,
 * electricity, cable) is meta.bill_type on a bill-payment transaction.
 */
export function transactionCategoryQuery(
  category: TransactionCategory,
): FilterQuery<TransactionDocument> {
  switch (category) {
    case TransactionCategory.BANK_TRANSFER:
      return { type: { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] } };
    case TransactionCategory.PAYMENT_REQUEST:
      return { type: TransactionType.PAYMENT_REQUEST };
    case TransactionCategory.BILLS:
      return { type: TransactionType.BILL_PAYMENT };
    default: {
      const billType = BILL_TYPE_BY_CATEGORY[category];
      return billType ? { type: TransactionType.BILL_PAYMENT, 'meta.bill_type': billType } : {};
    }
  }
}

export class TransactionFiltersDto extends PaginationDto {
  @ApiPropertyOptional({ enum: TransactionType })
  @IsOptional()
  @IsEnum(TransactionType)
  type?: TransactionType;

  @ApiPropertyOptional({
    enum: TransactionCategory,
    description:
      'Category filter: bank_transfer = bank-transfer + book-transfer; payment_request = payment-request; ' +
      'bills = every bill-payment; airtime / data / electricity / cable = bill-payment of that kind (meta.bill_type)',
  })
  @IsOptional()
  @IsEnum(TransactionCategory)
  category?: TransactionCategory;

  @ApiPropertyOptional({ description: 'Start date (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  from?: string;

  @ApiPropertyOptional({ description: 'End date (YYYY-MM-DD)' })
  @IsOptional()
  @IsDateString()
  to?: string;

  @ApiPropertyOptional({ description: 'Currency code (e.g. NGN)' })
  @IsOptional()
  @IsString()
  currency?: string;

  @ApiPropertyOptional({ enum: TransactionStatus })
  @IsOptional()
  @IsEnum(TransactionStatus)
  status?: TransactionStatus;
}
