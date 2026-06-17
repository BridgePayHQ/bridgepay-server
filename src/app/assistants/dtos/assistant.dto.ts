import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  Min,
  Length,
  IsNumberString,
} from 'class-validator';

export class ResolveAccountDto {
  @ApiProperty({ example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  account_number: string;

  @ApiProperty({ example: '058' })
  @IsString()
  @IsNotEmpty()
  bank_code: string;
}

export class InitiateWithdrawalDto {
  @ApiProperty({ example: '0123456789' })
  @IsString()
  @IsNotEmpty()
  account_number: string;

  @ApiProperty({ example: '058' })
  @IsString()
  @IsNotEmpty()
  bank_code: string;

  @ApiProperty({ description: 'session_id from /resolve step' })
  @IsString()
  @IsNotEmpty()
  session_id: string;

  @ApiProperty({ example: 'John Doe' })
  @IsString()
  @IsNotEmpty()
  recipient_name: string;

  @ApiProperty({ example: 'GTBank' })
  @IsString()
  @IsNotEmpty()
  bank_name: string;

  @ApiProperty({ example: 5000, description: 'Amount in Naira' })
  @IsNumber()
  @Min(100)
  amount: number;

  @ApiProperty({ required: false })
  @IsOptional()
  @IsString()
  narration?: string;
}

export class ConfirmWithdrawalDto {
  @ApiProperty({ example: '1234', description: '4-digit transaction PIN' })
  @IsString()
  @IsNotEmpty()
  @IsNumberString()
  @Length(4, 4)
  pin: string;
}
