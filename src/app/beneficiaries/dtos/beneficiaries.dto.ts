import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { BeneficiaryKind } from '../schemas/beneficiary.schema';

export class ListBeneficiariesDto {
  @ApiProperty({ enum: BeneficiaryKind })
  @IsEnum(BeneficiaryKind)
  kind: BeneficiaryKind;

  @ApiPropertyOptional({ enum: ['recents', 'favourites'], default: 'recents' })
  @IsOptional()
  @IsIn(['recents', 'favourites'])
  tab?: 'recents' | 'favourites';

  @ApiPropertyOptional({ description: 'Matches name, account number, username or bank' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  q?: string;

  @ApiPropertyOptional({ default: 50, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class SetFavouriteDto {
  @ApiProperty()
  @IsBoolean()
  is_favourite: boolean;
}

export class FavouriteFromTransactionDto {
  @ApiProperty({ description: "The transfer's transaction id (from initiate/confirm)" })
  @IsMongoId()
  transaction_id: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  is_favourite?: boolean;
}
