import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ConsumerFeeSweepStatus } from '../schemas/consumer-fee-sweep.schema';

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
}

export class HeldTransfersQueryDto extends PageDto {
  @ApiPropertyOptional({ description: 'Only transfers flagged for a person' })
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  needs_review?: boolean;
}

export class FeeSweepQueryDto extends PageDto {
  @ApiPropertyOptional({ enum: ConsumerFeeSweepStatus })
  @IsOptional()
  @IsEnum(ConsumerFeeSweepStatus)
  status?: ConsumerFeeSweepStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  user_id?: string;
}

export class ResolveHeldTransferDto {
  @ApiProperty({
    enum: ['completed', 'failed'],
    description:
      'completed: SafeHaven paid it. failed: it was not paid; the hold is refunded.',
  })
  @IsIn(['completed', 'failed'])
  outcome: 'completed' | 'failed';

  @ApiProperty({ description: 'What SafeHaven said, for the audit trail' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}
