import { ApiProperty } from '@nestjs/swagger';
import { IsInt, IsPositive } from 'class-validator';

export class CreatePayLinkPaymentDto {
  @ApiProperty({
    example: 500_000,
    description: 'What the payer will transfer, in kobo. Whole naira only.',
  })
  @IsInt()
  @IsPositive()
  amount_kobo: number;
}
