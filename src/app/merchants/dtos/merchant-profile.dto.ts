import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { MerchantAddressDto } from './merchant-registration.dto';
import {
  STAFF_BAND_CODES,
  VOLUME_BAND_CODES,
} from '../merchant-profile.catalogue';

export const PROFILE_DESCRIPTION_MAX_LENGTH = 500;
export const PROFILE_DESCRIPTION_MIN_LENGTH = 20;
export const EARLIEST_FOUNDED_YEAR = 1850;

/** Trims; an empty string clears the field (null). */
const clean = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed === '' ? null : trimmed;
};

/** Description keeps its line breaks; only runs of spaces are tidied. */
const cleanText = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value
    .replace(/[^\S\n]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return trimmed === '' ? null : trimmed;
};

const present = (field: string) => (o: Record<string, unknown>) =>
  o[field] !== null && o[field] !== undefined;

/**
 * Settings → Business profile. Every field is optional: send what changed.
 * `null` (or an empty string) clears a field. Sector and sub-category are
 * checked against the organisation's own list in the service.
 */
export class UpdateMerchantProfileDto {
  @ApiPropertyOptional({
    description: 'What the organisation does, 20–500 characters',
    example: 'We run two bakeries in Lekki and supply bread to supermarkets.',
  })
  @IsOptional()
  @Transform(cleanText)
  @ValidateIf(present('description'))
  @IsString()
  @MinLength(PROFILE_DESCRIPTION_MIN_LENGTH, {
    message: `Describe the business in at least ${PROFILE_DESCRIPTION_MIN_LENGTH} characters`,
  })
  @MaxLength(PROFILE_DESCRIPTION_MAX_LENGTH)
  description?: string | null;

  @ApiPropertyOptional({ example: 'food' })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('sector'))
  @IsString()
  @MaxLength(40)
  sector?: string | null;

  @ApiPropertyOptional({ example: 'food.bakery' })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('sub_sector'))
  @IsString()
  @MaxLength(60)
  sub_sector?: string | null;

  @ApiPropertyOptional({ example: 2015 })
  @IsOptional()
  @ValidateIf(present('founded_year'))
  @Type(() => Number)
  @IsInt()
  @Min(EARLIEST_FOUNDED_YEAR)
  @Max(new Date().getFullYear() + 1)
  founded_year?: number | null;

  @ApiPropertyOptional({ enum: STAFF_BAND_CODES })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('staff_band'))
  @IsIn(STAFF_BAND_CODES)
  staff_band?: string | null;

  @ApiPropertyOptional({ enum: VOLUME_BAND_CODES })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('monthly_volume_band'))
  @IsIn(VOLUME_BAND_CODES)
  monthly_volume_band?: string | null;

  @ApiPropertyOptional({ example: 'lekkibakes.com' })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('website'))
  @IsString()
  @MaxLength(200)
  website?: string | null;

  @ApiPropertyOptional({
    description: 'Handle or profile link',
    example: '@lekkibakes',
  })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('instagram'))
  @IsString()
  @MaxLength(200)
  instagram?: string | null;

  @ApiPropertyOptional({ description: 'Page name or link' })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('facebook'))
  @IsString()
  @MaxLength(200)
  facebook?: string | null;

  @ApiPropertyOptional({ description: 'Handle or profile link' })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('x'))
  @IsString()
  @MaxLength(200)
  x?: string | null;

  @ApiPropertyOptional({
    description: 'WhatsApp business number',
    example: '08012345678',
  })
  @IsOptional()
  @Transform(clean)
  @ValidateIf(present('whatsapp'))
  @IsString()
  @MaxLength(20)
  whatsapp?: string | null;
}

export class MerchantBranchDto {
  @ApiProperty({ example: 'Lekki branch' })
  @Transform(clean)
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  name: string;

  @ApiProperty({ type: MerchantAddressDto })
  @ValidateNested()
  @Type(() => MerchantAddressDto)
  address: MerchantAddressDto;
}
