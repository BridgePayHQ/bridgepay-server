import { IsString, IsNotEmpty, IsOptional, IsEnum } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaginationDto } from '@common/dtos/pagination.dto';
import { PaymentRequestStatus } from '../schemas/payment-request.schema';

export class AdminQueryPaymentRequestsDto extends PaginationDto {
  @ApiPropertyOptional({ description: 'Filter by user ID' })
  @IsOptional()
  @IsString()
  user_id?: string;

  @ApiPropertyOptional({ description: 'Filter by assigned assistant ID' })
  @IsOptional()
  @IsString()
  assigned_assistant_id?: string;

  @ApiPropertyOptional({ enum: PaymentRequestStatus, description: 'Filter by status' })
  @IsOptional()
  @IsEnum(PaymentRequestStatus)
  status?: PaymentRequestStatus;
}

export class AssignPaymentRequestDto {
  @ApiProperty({ description: 'ID of the payment assistant to assign to this request' })
  @IsString()
  @IsNotEmpty()
  assistant_id: string;
}

export class AdminCancelPaymentRequestDto {
  @ApiPropertyOptional({ description: 'Reason for cancellation' })
  @IsOptional()
  @IsString()
  reason?: string;
}
