import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  Min,
  Length,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ResolveRecipientDto {
  @ApiProperty({
    example: 'john@example.com',
    description: 'Email, username (with or without @), or account number',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;
}

export class InitiateTransferDto {
  @ApiProperty({
    example: 'john@example.com',
    description: 'Recipient email, username, or account number',
  })
  @IsString()
  @IsNotEmpty()
  identifier: string;

  @ApiProperty({ example: 500, description: 'Amount in Naira' })
  @IsNumber()
  @Min(1)
  amount: number;

  @ApiPropertyOptional({ example: 'Lunch money' })
  @IsOptional()
  @IsString()
  remark?: string;
}

export class ConfirmTransferDto {
  @ApiProperty({ example: '1234', description: 'Transaction PIN (4–6 digits)' })
  @IsString()
  @IsNotEmpty()
  @Length(4, 6)
  pin: string;
}
