import { IsNumber, Min, Max } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateAssistantCommissionDto {
  @ApiProperty({
    description: 'Commission rate as a decimal between 0 and 1 (e.g. 0.25 = 25%)',
    example: 0.25,
    minimum: 0,
    maximum: 1,
  })
  @IsNumber()
  @Min(0)
  @Max(1)
  rate: number;
}
