import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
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
