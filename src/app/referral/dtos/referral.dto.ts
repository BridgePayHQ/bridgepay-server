import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsInt, Min, IsOptional } from 'class-validator';
import { Type } from 'class-transformer';

export class GetEarningsQueryDto {
  @ApiProperty({ required: false, default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiProperty({ required: false, default: 20, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  limit?: number = 20;
}

/** POST /referral/install-claim: which app is asking. */
export class InstallClaimDto {
  @ApiProperty({ enum: ['personal', 'business'], required: false, default: 'personal' })
  @IsOptional()
  @IsIn(['personal', 'business'])
  app?: 'personal' | 'business';
}
