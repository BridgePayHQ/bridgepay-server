import { IsString, IsNotEmpty, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class CompletePaymentRequestDto {
  @ApiProperty({ example: '411111', description: 'First 6 digits of the card used to complete payment' })
  @IsString()
  @IsNotEmpty()
  first_6: string;

  @ApiProperty({ example: '1111', description: 'Last 4 digits of the card used to complete payment' })
  @IsString()
  @IsNotEmpty()
  last_4: string;
}

export class RejectPaymentRequestDto {
  @ApiProperty({ example: 'Card declined at checkout', description: 'Reason for rejecting this payment request' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}
