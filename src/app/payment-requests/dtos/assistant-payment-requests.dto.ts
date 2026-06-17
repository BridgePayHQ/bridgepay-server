import { IsString, IsNotEmpty, MaxLength, IsIn } from 'class-validator';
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

export class DisputePaymentRequestDto {
  @ApiProperty({ example: 'The item I ordered was not delivered', description: 'Reason for disputing this payment request' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}

export class ResolveDisputeDto {
  @ApiProperty({ enum: ['complete', 'refund'], description: 'Outcome of admin dispute resolution' })
  @IsIn(['complete', 'refund'])
  outcome: 'complete' | 'refund';

  @ApiProperty({ required: false, description: 'Optional admin note about the resolution' })
  @IsString()
  @MaxLength(500)
  note?: string;
}
