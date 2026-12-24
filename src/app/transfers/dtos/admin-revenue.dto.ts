import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ConsumerFeeSweepStatus } from '../schemas/consumer-fee-sweep.schema';
import { FeeCollectionTrigger } from '../schemas/fee-collection.schema';
import { FeeRefundStatus } from '../schemas/fee-refund.schema';

class PageDto {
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

  @ApiPropertyOptional({ description: 'Only this customer' })
  @IsOptional()
  @IsString()
  user_id?: string;
}

class DateRangeDto extends PageDto {
  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;
}

export class OwedFeesQueryDto extends DateRangeDto {
  @ApiPropertyOptional({ enum: ['transfer', 'bill', 'gift'] })
  @IsOptional()
  @IsIn(['transfer', 'bill', 'gift'])
  source?: 'transfer' | 'bill' | 'gift';
}

export class FeeCollectionsQueryDto extends DateRangeDto {
  @ApiPropertyOptional({ enum: ConsumerFeeSweepStatus })
  @IsOptional()
  @IsEnum(ConsumerFeeSweepStatus)
  status?: ConsumerFeeSweepStatus;

  @ApiPropertyOptional({ enum: FeeCollectionTrigger })
  @IsOptional()
  @IsEnum(FeeCollectionTrigger)
  trigger?: FeeCollectionTrigger;
}

export class CollectNowDto {
  @ApiPropertyOptional({
    description:
      "One customer's fees only. Leave out for everyone (customers and organisations).",
  })
  @IsOptional()
  @IsString()
  user_id?: string;
}

export class FeeRefundsQueryDto extends PageDto {
  @ApiPropertyOptional({ enum: FeeRefundStatus })
  @IsOptional()
  @IsEnum(FeeRefundStatus)
  status?: FeeRefundStatus;
}

export class RequestFeeRefundDto {
  @ApiProperty({
    description: 'The reversed transaction whose collected fee is due back',
  })
  @IsMongoId()
  transaction_id: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class DecideFeeRefundDto {
  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class RejectFeeRefundDto {
  @ApiProperty({ maxLength: 500, description: 'Why it is rejected' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}
