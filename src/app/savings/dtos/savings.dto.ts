import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import {
  AutoSaveFrequency,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import { MAX_TARGET_KOBO, MIN_MOVE_KOBO } from '../savings-config';
import { ISO_DATE_PATTERN } from '../../../common/constants/patterns';

const PIN_RULE = /^\d{4}$/;
const COLOR_RULE = /^#[0-9a-fA-F]{6}$/;

/** The transaction PIN, required on every action in plan §1 D7. */
export class PinDto {
  @ApiProperty({ example: '1234', description: 'Transaction PIN (4 digits)' })
  @IsString()
  @Matches(PIN_RULE, { message: 'PIN must be 4 digits' })
  pin: string;
}

export class AutoSaveDto {
  @ApiProperty()
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({ description: 'Amount per run, in kobo' })
  @ValidateIf((o: AutoSaveDto) => o.enabled)
  @IsInt()
  @Min(1)
  amount_kobo?: number;

  @ApiPropertyOptional({ enum: AutoSaveFrequency })
  @ValidateIf((o: AutoSaveDto) => o.enabled)
  @IsEnum(AutoSaveFrequency)
  frequency?: AutoSaveFrequency;

  @ApiPropertyOptional({
    description: 'WEEKLY: 0 (Sunday) – 6. MONTHLY: 1 – 28. Ignored for DAILY.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(28)
  day?: number;
}

export class CreateSavingsPlanDto extends PinDto {
  @ApiProperty({ example: 'Rent', maxLength: 40 })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name: string;

  @ApiProperty({
    enum: SavingsPlanType,
    description: 'FLEXIBLE ("Flexible") or FIXED ("Locked")',
  })
  @IsEnum(SavingsPlanType)
  type: SavingsPlanType;

  @ApiProperty({ description: 'Target in kobo (required; at least min_move_kobo)', example: 50_000_000 })
  @Type(() => Number)
  @IsInt({ message: 'Set a target amount for this goal' })
  @Min(MIN_MOVE_KOBO, { message: 'The target must be at least ₦100' })
  @Max(MAX_TARGET_KOBO, { message: 'The target is too large' })
  target_kobo: number;

  @ApiPropertyOptional({
    description: 'FIXED: one of the lengths in GET /savings/config',
  })
  @IsOptional()
  @IsInt()
  lock_days?: number;

  @ApiPropertyOptional({
    description: 'FIXED: a custom maturity date (YYYY-MM-DD, Lagos)',
    example: '2027-06-30',
  })
  @IsOptional()
  @IsString()
  @Matches(ISO_DATE_PATTERN, { message: 'Use YYYY-MM-DD' })
  maturity_date?: string;

  @ApiPropertyOptional({ description: 'First deposit, in kobo' })
  @IsOptional()
  @IsInt()
  @Min(1)
  initial_amount_kobo?: number;

  @ApiPropertyOptional({ type: AutoSaveDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutoSaveDto)
  auto_save?: AutoSaveDto;

  @ApiPropertyOptional({ description: 'FIXED: must be true' })
  @IsOptional()
  @IsBoolean()
  accept_terms?: boolean;

  @ApiPropertyOptional({ description: 'FIXED: the version from GET /savings/config' })
  @IsOptional()
  @IsString()
  terms_version?: string;

  @ApiPropertyOptional({ example: 'home' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  icon?: string;

  @ApiPropertyOptional({ example: '#3B82F6' })
  @IsOptional()
  @Matches(COLOR_RULE, { message: 'color must be a hex colour like #3B82F6' })
  color?: string;
}

export class UpdateSavingsPlanDto {
  @ApiPropertyOptional({ maxLength: 40 })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  name?: string;

  @ApiPropertyOptional({ description: 'New target in kobo (a goal always has one; it cannot be removed)' })
  // Skipped only when left out: null (removing the target) is rejected.
  @ValidateIf((_o, v) => v !== undefined)
  @Type(() => Number)
  @IsInt({ message: 'The target must be an amount' })
  @Min(MIN_MOVE_KOBO, { message: 'The target must be at least ₦100' })
  @Max(MAX_TARGET_KOBO, { message: 'The target is too large' })
  target_kobo?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(32)
  icon?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(COLOR_RULE, { message: 'color must be a hex colour like #3B82F6' })
  color?: string;

  @ApiPropertyOptional({ type: AutoSaveDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutoSaveDto)
  auto_save?: AutoSaveDto;

  @ApiPropertyOptional({
    description: 'Required when turning auto-save on or changing it',
  })
  @IsOptional()
  @IsString()
  @Matches(PIN_RULE, { message: 'PIN must be 4 digits' })
  pin?: string;
}

export class SavingsAmountDto extends PinDto {
  @ApiProperty({ description: 'Amount in kobo', example: 500000 })
  @IsInt()
  @Min(1)
  amount_kobo: number;
}

/**
 * A Locked goal's one early withdrawal: any amount up to 50% of the balance
 * (see GET /savings/plans/:id/break-quote for the limit), no fee.
 */
export class BreakSavingsPlanDto extends PinDto {
  @ApiProperty({ description: 'Amount in kobo: at least min_move_kobo, at most max_kobo from the break-quote' })
  @Type(() => Number)
  @IsInt({ message: 'Enter the amount to withdraw' })
  @Min(MIN_MOVE_KOBO, { message: 'The minimum is ₦100' })
  amount_kobo: number;

  @ApiPropertyOptional({ description: 'Ignored (older app versions sent it)' })
  @IsOptional()
  @IsString()
  quote_id?: string;
}

export class DeleteSavingsPlanDto extends PinDto {
  @ApiPropertyOptional({
    description:
      'Move the remaining balance to the wallet first (Flexible, or matured Locked)',
  })
  @IsOptional()
  @IsBoolean()
  withdraw_remaining?: boolean;
}

export class ListSavingsPlansDto {
  @ApiPropertyOptional({
    enum: [...Object.values(SavingsPlanStatus), 'open'],
    description: '"open" (default) = ACTIVE and MATURED',
  })
  @IsOptional()
  @IsIn([...Object.values(SavingsPlanStatus), 'open', 'all'])
  status?: SavingsPlanStatus | 'open' | 'all';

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
  @Max(50)
  limit?: number = 20;
}

export class PageDto {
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
  @Max(50)
  limit?: number = 20;
}

export class ResolveSavingsMoveDto {
  @ApiProperty({
    enum: ['resume', 'fail'],
    description:
      'resume: finish the remaining steps. fail: close a move whose legs never ran.',
  })
  @IsIn(['resume', 'fail'])
  action: 'resume' | 'fail';

  @ApiProperty({ description: 'Why, for the audit trail' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}
