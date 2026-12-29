import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MerchantStatus } from '../schemas/merchant.schema';
import {
  ACCOUNT_NUMBER_PATTERN,
  ISO_DATE_PATTERN,
  MONTH_PATTERN,
} from '../../../common/constants/patterns';

// ─── Donations ────────────────────────────────────────────────────────────────

export class DonationsQueryDto {
  @ApiPropertyOptional({
    example: '2026-09',
    description: 'A month. Leave out, with from/to, for all time.',
  })
  @IsOptional()
  @IsString()
  @Matches(MONTH_PATTERN, { message: 'month must be YYYY-MM' })
  month?: string;

  @ApiPropertyOptional({
    example: '2026-09-01',
    description: 'First day of chosen dates (Lagos), with to; overrides month',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-09-30',
    description: 'Last day of chosen dates (Lagos), included',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  purpose_id?: string;

  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

export class DonationsExportQueryDto {
  @ApiPropertyOptional({
    example: '2026-09',
    description: 'A month. Leave out, with from/to, for all time.',
  })
  @IsOptional()
  @IsString()
  @Matches(MONTH_PATTERN, { message: 'month must be YYYY-MM' })
  month?: string;

  @ApiPropertyOptional({
    example: '2026-09-01',
    description: 'First day of chosen dates (Lagos), with to; overrides month',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-09-30',
    description: 'Last day of chosen dates (Lagos), included',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsMongoId()
  purpose_id?: string;
}

// ─── Transactions ─────────────────────────────────────────────────────────────

export class TransactionsQueryDto {
  @ApiPropertyOptional({
    example: '2026-09',
    description: 'A month. Leave out, with from/to, for all time.',
  })
  @IsOptional()
  @IsString()
  @Matches(MONTH_PATTERN, { message: 'month must be YYYY-MM' })
  month?: string;

  @ApiPropertyOptional({
    example: '2026-09-01',
    description: 'First day of chosen dates (Lagos), with to; overrides month',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'from must be YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({
    example: '2026-09-30',
    description: 'Last day of chosen dates (Lagos), included',
  })
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'to must be YYYY-MM-DD' })
  to?: string;

  @ApiPropertyOptional({
    enum: ['all', 'in', 'out'],
    default: 'all',
    description: 'in: payments received; out: transfers sent',
  })
  @IsOptional()
  @IsIn(['all', 'in', 'out'])
  direction?: 'all' | 'in' | 'out';

  @ApiPropertyOptional({ description: 'Opaque cursor from the previous page' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  cursor?: string;
}

// ─── Withdrawals ──────────────────────────────────────────────────────────────

export class QuoteWithdrawalDto {
  @ApiProperty()
  @IsMongoId()
  purpose_id: string;

  @ApiProperty({ description: 'Amount in kobo', example: 5000000 })
  @IsInt()
  @Min(1)
  amount_kobo: number;
}

export class CreateWithdrawalDto {
  @ApiProperty()
  @IsMongoId()
  quote_id: string;

  @ApiProperty({
    description: "The staff member's 4-digit transaction passcode",
    example: '1234',
  })
  @IsString()
  @Matches(/^\d{4}$/, { message: 'Passcode must be 4 digits' })
  pin: string;
}

// ─── Admin ────────────────────────────────────────────────────────────────────

export class AdminMerchantsQueryDto {
  @ApiPropertyOptional({ enum: MerchantStatus })
  @IsOptional()
  @IsEnum(MerchantStatus)
  status?: MerchantStatus;

  @ApiPropertyOptional({
    description: 'Search by organisation name or CAC number',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  // Business profile filters (Settings → Business profile in the app).
  @ApiPropertyOptional({ description: 'Sector code, e.g. food' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  sector?: string;

  @ApiPropertyOptional({ description: 'Category code, e.g. food.bakery' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sub_sector?: string;

  @ApiPropertyOptional({ description: 'Staff band code, e.g. 11_50' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  staff_band?: string;

  @ApiPropertyOptional({ description: 'Monthly volume band code, e.g. 2m_10m' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  volume_band?: string;

  @ApiPropertyOptional({
    description:
      'State code, e.g. NG-LA: head office or any branch in that state',
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  state_code?: string;

  @ApiPropertyOptional({ enum: ['complete', 'incomplete'] })
  @IsOptional()
  @IsIn(['complete', 'incomplete'])
  profile?: 'complete' | 'incomplete';

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

/**
 * Approval needs no body. A settlement account (for withdrawals to the
 * organisation's own bank) may still be given; then all three bank fields
 * are required and SafeHaven verifies the account by name enquiry.
 */
export class ApproveMerchantDto {
  @ApiPropertyOptional({ example: '058' })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(6)
  bank_code?: string;

  @ApiPropertyOptional({ example: 'Guaranty Trust Bank' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  bank_name?: string;

  @ApiPropertyOptional({ description: '10-digit NUBAN', example: '0123456789' })
  @IsOptional()
  @IsString()
  @Matches(ACCOUNT_NUMBER_PATTERN, {
    message: 'Account number must be 10 digits',
  })
  account_number?: string;

  @ApiPropertyOptional({
    description:
      'Used only when SafeHaven name enquiry is unavailable (mock mode); otherwise the enquiry result wins.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  account_name?: string;
}

export class RepairLedgerDto {
  @ApiProperty({
    example:
      'Withdrawal BPW-… interrupted mid-confirmation; ledger confirms the debit never landed.',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class ResolveWithdrawalDto {
  @ApiProperty({
    enum: ['refund', 'complete', 'reversed'],
    description:
      'refund (in review only, checked with SafeHaven first): nothing was paid — return amount + fee to the purpose. complete: the bank confirmed it was paid. reversed (completed only): the bank sent a completed transfer back — refund it once.',
  })
  @IsIn(['refund', 'complete', 'reversed'])
  action: 'refund' | 'complete' | 'reversed';

  @ApiProperty({
    example: 'SafeHaven support confirmed session 0001… settled on 30 Sep.',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(500)
  reason: string;
}

export class SuspendMerchantDto {
  @ApiPropertyOptional({ example: 'Documents did not match the CAC record.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class PlaceUnderReviewDto {
  @ApiProperty({
    example: 'CAC number belongs to a different company on the CAC portal.',
    description:
      'Why the account is on hold. For operations only; the organisation is not shown it.',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  reason: string;
}

export class LiftReviewDto {
  @ApiPropertyOptional({
    example: 'CAC re-verified with a fresh status report.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ReviewDocumentDto {
  @ApiProperty({ enum: ['approve', 'reject'] })
  @IsIn(['approve', 'reject'])
  decision: 'approve' | 'reject';

  @ApiPropertyOptional({
    example: 'The address on the bill doesn’t match the registered address.',
    description: 'Required to reject; shown to the organisation.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  @ApiPropertyOptional({
    example:
      'Upload a utility bill from the last three months that shows the registered address.',
    description:
      'What the organisation should do next; shown to them. Defaults to uploading a new copy.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  next_step?: string;
}

/** Every organisation's payments in and transfers out (admin Transaction History). */
export class AdminBusinessTransactionsQueryDto {
  @ApiPropertyOptional({
    enum: ['in', 'out'],
    description:
      'Payments received (in) or transfers sent (out); both when omitted',
  })
  @IsOptional()
  @IsIn(['in', 'out'])
  direction?: 'in' | 'out';

  @ApiPropertyOptional({
    example: '2026-12-01',
    description: 'From this day (inclusive)',
  })
  @IsOptional()
  @IsString()
  from?: string;

  @ApiPropertyOptional({
    example: '2026-12-15',
    description: 'Up to the end of this day',
  })
  @IsOptional()
  @IsString()
  to?: string;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 10;
}
