import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { PROGRESS_TARGET_MAX_KOBO } from '../purpose-share';
import {
  PURPOSE_COLORS,
  PURPOSE_ICONS,
  type PurposeColor,
  type PurposeIcon,
} from '../schemas/purpose.schema';
import { MONTH_PATTERN } from '../../../common/constants/patterns';

/** "YYYY-MM"; defaults to the current month (Africa/Lagos) when omitted. */
export class MonthQueryDto {
  @ApiPropertyOptional({ example: '2026-09' })
  @IsOptional()
  @IsString()
  @Matches(MONTH_PATTERN, { message: 'month must be YYYY-MM' })
  month?: string;
}

export class CreatePurposeDto {
  @ApiProperty({ example: 'Building Fund' })
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  name: string;

  @ApiProperty({ enum: PURPOSE_ICONS, example: 'building' })
  @IsIn(PURPOSE_ICONS)
  icon: PurposeIcon;

  @ApiProperty({ enum: PURPOSE_COLORS, example: 'purple' })
  @IsIn(PURPOSE_COLORS)
  color: PurposeColor;
}

export class RenamePurposeDto {
  @ApiProperty({ example: 'Building Fund' })
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  name: string;
}

/**
 * What the public may see of a pocket's progress. All three are replaced
 * together: leaving the target or the end date out clears it.
 */
export class SetPurposeProgressDto {
  @ApiProperty({
    description: 'Show what this pocket has raised to anyone with its link',
  })
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({
    description: 'Target in kobo, whole naira; null for none',
    example: 500000000,
    nullable: true,
  })
  @ValidateIf((o: SetPurposeProgressDto) => o.target_kobo != null)
  @IsInt()
  @Min(100)
  @Max(PROGRESS_TARGET_MAX_KOBO)
  target_kobo?: number | null;

  @ApiPropertyOptional({
    description: 'When the raising ends; null for no end',
    example: '2027-01-31T22:59:59.000Z',
    nullable: true,
  })
  @ValidateIf((o: SetPurposeProgressDto) => o.ends_at != null)
  @IsISO8601({ strict: true })
  ends_at?: string | null;
}

/** Move money from one pocket to another (business organisations). */
export class MovePurposeMoneyDto {
  @ApiProperty({ description: 'The pocket the money leaves' })
  @IsMongoId()
  from_purpose_id: string;

  @ApiProperty({ description: 'The pocket the money goes to' })
  @IsMongoId()
  to_purpose_id: string;

  @ApiProperty({ description: 'Amount in kobo', example: 500000 })
  @IsInt()
  @Min(1)
  amount_kobo: number;
}
