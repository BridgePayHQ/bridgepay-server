import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { GivingCategory } from '../giving-category';

export class OrganisationsQueryDto {
  @ApiPropertyOptional({
    description: 'Organisation name to search for',
    example: 'Grace Chapel',
  })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

  @ApiPropertyOptional({
    enum: GivingCategory,
    description: 'Religious organisations, or NGOs and charities',
  })
  @IsOptional()
  @IsEnum(GivingCategory)
  category?: GivingCategory;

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

/** ₦10 minimum. */
export const MIN_GIFT_KOBO = 1_000;

export class GiveDto {
  @ApiProperty()
  @IsMongoId()
  organisation_id: string;

  @ApiProperty()
  @IsMongoId()
  purpose_id: string;

  @ApiProperty({ description: 'Amount in kobo', example: 500000 })
  @IsInt()
  @Min(MIN_GIFT_KOBO)
  amount_kobo: number;

  @ApiPropertyOptional({
    description: 'Hide your name from the organisation (NFR-24)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;

  @ApiPropertyOptional({
    description:
      'Let the organisation see your email (for receipts / thank-yous; MER-31)',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  share_email?: boolean;

  @ApiPropertyOptional({
    description:
      'The fee the donor was shown (GET /giving/fee). If prices changed since, the gift is refused with PRICE_CHANGED rather than charged differently.',
    example: 5000,
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expected_fee_kobo?: number;

  @ApiPropertyOptional({
    description: 'Short note for the organisation',
    example: 'For the building fund',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  message?: string;

  @ApiProperty({ description: 'Your 4-digit transaction PIN', example: '1234' })
  @IsString()
  @Matches(/^\d{4}$/, { message: 'PIN must be 4 digits' })
  pin: string;
}

/** GET /giving/fee: what a gift of this amount costs the donor. */
export class GiftFeeQueryDto {
  @ApiProperty({ example: 500000, description: 'The gift, in kobo' })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100_000_000_000)
  amount_kobo: number;
}
