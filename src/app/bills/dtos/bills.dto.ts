import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { BillType } from '../bills.util';
import { MONTH_PATTERN } from '../../../common/constants/patterns';

const trimmed = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class BillTypeQueryDto {
  @ApiProperty({ enum: BillType })
  @IsEnum(BillType)
  type: BillType;
}

export class VerifyBillDto {
  @ApiProperty({ enum: BillType })
  @IsEnum(BillType)
  type: BillType;

  @ApiProperty({ description: 'Provider id from GET /bills/categories' })
  @IsMongoId()
  category_id: string;

  @ApiProperty({ description: 'Meter, smart card or phone number' })
  @Transform(trimmed)
  @IsString()
  @MaxLength(20)
  customer_number: string;
}

export class PayBillDto extends VerifyBillDto {
  @ApiProperty({ description: 'Amount in kobo, in whole naira', example: 500000 })
  @IsInt()
  @Min(100)
  amount_kobo: number;

  @ApiPropertyOptional({ description: 'Required for data and cable TV' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  bundle_code?: string;

  @ApiProperty({ description: 'Transaction PIN' })
  @Matches(/^\d{4}$/, { message: 'PIN must be 4 digits' })
  pin: string;
}

export class BillCommissionQueryDto {
  @ApiPropertyOptional({ example: '2026-11', description: 'Month (YYYY-MM); this month when left out' })
  @IsOptional()
  @IsString()
  @Matches(MONTH_PATTERN, { message: 'month must be YYYY-MM' })
  month?: string;
}

export class BillQuoteQueryDto {
  @ApiProperty({ enum: BillType })
  @IsEnum(BillType)
  type: BillType;

  @ApiProperty({ example: '64b000000000000000000002' })
  @IsMongoId()
  category_id: string;

  @ApiProperty({ example: 10000, description: 'Amount in kobo' })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? Number(value) : value))
  @IsInt()
  @Min(100)
  amount_kobo: number;
}
