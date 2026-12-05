import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsInt,
  IsOptional,
  IsPositive,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreatePayLinkPaymentDto {
  @ApiProperty({
    example: 500_000,
    description: 'What the payer will transfer, in kobo. Whole naira only.',
  })
  @IsInt()
  @IsPositive()
  amount_kobo: number;
}

export class RetryPayLinkPaymentDto {
  @ApiPropertyOptional({
    description:
      'Needed only when SafeHaven gives no final answer on the last attempt: the admin has looked at the collection account statement and the forward is not on it.',
  })
  @IsOptional()
  @IsBoolean()
  confirm_not_sent?: boolean;

  @ApiPropertyOptional({ description: 'Why, for the record.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class SettlePayLinkPaymentDto {
  @ApiProperty({
    description:
      'How the business was paid: the session id or reference of the transfer made by hand.',
  })
  @IsString()
  @MinLength(10, {
    message: 'Say how it was paid: the session id or reference of the transfer.',
  })
  @MaxLength(500)
  note: string;
}
