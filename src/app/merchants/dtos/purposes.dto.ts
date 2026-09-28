import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  PURPOSE_COLORS,
  PURPOSE_ICONS,
  type PurposeColor,
  type PurposeIcon,
} from '../schemas/purpose.schema';

/** "YYYY-MM"; defaults to the current month (Africa/Lagos) when omitted. */
export class MonthQueryDto {
  @ApiPropertyOptional({ example: '2026-09' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month must be YYYY-MM' })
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
