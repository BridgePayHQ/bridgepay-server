import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { ACCOUNT_NUMBER_PATTERN } from '../../../common/constants/patterns';
import { SettlementRequestStatus } from '../schemas/settlement-request.schema';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value;

/** Settings → Settlement account: where payouts should go. */
export class RequestSettlementAccountDto {
  @ApiProperty({
    description: 'A `code` from GET /merchant/transfers/banks',
    example: '000013',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9]{3,10}$/, { message: 'Choose a bank from the list' })
  bank_code: string;

  @ApiProperty({ description: '10-digit NUBAN', example: '0123456789' })
  @IsString()
  @Matches(ACCOUNT_NUMBER_PATTERN, {
    message: 'Account number must be 10 digits',
  })
  account_number: string;
}

export class ApproveSettlementRequestDto {
  @ApiPropertyOptional({ description: 'What was checked, for the record' })
  @IsOptional()
  @IsString()
  @Transform(trim)
  @MaxLength(500)
  note?: string;
}

export class RejectSettlementRequestDto {
  @ApiProperty({
    description: 'Why: shown to the organisation',
    example: 'The account belongs to a different company.',
  })
  @IsString()
  @Transform(trim)
  @MinLength(5)
  @MaxLength(500)
  note: string;
}

export class AdminSettlementRequestsQueryDto {
  @ApiPropertyOptional({ enum: SettlementRequestStatus })
  @IsOptional()
  @IsEnum(SettlementRequestStatus)
  status?: SettlementRequestStatus;

  @ApiPropertyOptional({ description: 'Only this organisation' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  merchant_id?: string;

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
