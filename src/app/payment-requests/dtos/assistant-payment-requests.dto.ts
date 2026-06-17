import { IsString, IsNotEmpty, IsOptional, MaxLength, IsIn } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '@common/dtos/pagination.dto';

export class CompletePaymentRequestDto {
  @ApiPropertyOptional({ example: '411111', description: 'First 6 digits of the card used. Optional if already saved via PATCH /:id/details.' })
  @IsOptional()
  @IsString()
  first_6?: string;

  @ApiPropertyOptional({ example: '1111', description: 'Last 4 digits of the card used. Optional if already saved via PATCH /:id/details.' })
  @IsOptional()
  @IsString()
  last_4?: string;
}

export class SavePaymentRequestDetailsDto {
  @ApiPropertyOptional({ example: 'Payment went through after 3 attempts', maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  assistant_note?: string;

  @ApiPropertyOptional({ example: '411111' })
  @IsOptional()
  @IsString()
  first_6?: string;

  @ApiPropertyOptional({ example: '1111' })
  @IsOptional()
  @IsString()
  last_4?: string;

  @ApiPropertyOptional({ description: 'AssistantCard._id for display reference' })
  @IsOptional()
  @IsString()
  card_id?: string;

  @ApiPropertyOptional({ example: 'Access Bank' })
  @IsOptional()
  @IsString()
  bank_name?: string;

  @ApiPropertyOptional({ example: 'Aisha Muhammad' })
  @IsOptional()
  @IsString()
  cardholder_name?: string;
}

export class AssistantHistoryQueryDto extends PaginationDto {
  @ApiPropertyOptional({ enum: ['all', 'completed', 'processing', 'cancelled'], description: 'Tab filter' })
  @IsOptional()
  @IsIn(['all', 'completed', 'processing', 'cancelled'])
  tab?: 'all' | 'completed' | 'processing' | 'cancelled';

  @ApiPropertyOptional({ description: 'Search by website name' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;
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
