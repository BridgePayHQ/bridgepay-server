import { ApiProperty } from '@nestjs/swagger';
import { IsNumber, IsPositive, Min } from 'class-validator';

export class GetEarningsQueryDto {
  @ApiProperty({ required: false, default: 1, minimum: 1 })
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @ApiProperty({ required: false, default: 20, minimum: 1 })
  @IsNumber()
  @Min(1)
  limit?: number = 20;
}
