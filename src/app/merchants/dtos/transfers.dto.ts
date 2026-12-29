import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsMongoId,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { ACCOUNT_NUMBER_PATTERN } from '../../../common/constants/patterns';

export const TRANSFER_NARRATION_MAX_LENGTH = 60;

/** Collapses whitespace and drops control characters from a free-text note. */
const cleanNote = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : value;

export class ResolveTransferRecipientDto {
  @ApiProperty({
    description: 'A `code` from GET /merchant/transfers/banks',
    example: '000013',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9]{3,10}$/, { message: 'Choose a bank from the list' })
  bank_code: string;

  @ApiProperty({ description: '10-digit NUBAN', example: '0123456789' })
  @IsString()
  @Matches(ACCOUNT_NUMBER_PATTERN, { message: 'Account number must be 10 digits' })
  account_number: string;
}

export const TRANSFER_REQUEST_NOTE_MAX_LENGTH = 200;
export const TRANSFER_DECLINE_REASON_MAX_LENGTH = 200;

export class CreateTransferRequestDto {
  @ApiProperty({ description: 'A quote from POST /merchant/transfers/quote' })
  @IsMongoId()
  quote_id: string;

  @ApiPropertyOptional({
    description: 'Why the transfer is needed; shown to whoever approves it',
    example: 'Hall rent for December',
  })
  @IsOptional()
  @Transform(cleanNote)
  @IsString()
  @MaxLength(TRANSFER_REQUEST_NOTE_MAX_LENGTH)
  note?: string;
}

export class DeclineTransferRequestDto {
  @ApiPropertyOptional({
    description: 'Shown to the person who asked',
    example: 'We paid this last week',
  })
  @IsOptional()
  @Transform(cleanNote)
  @IsString()
  @MaxLength(TRANSFER_DECLINE_REASON_MAX_LENGTH)
  reason?: string;
}

export class TransferRequestsQueryDto {
  @ApiPropertyOptional({ enum: ['pending', 'all'], default: 'all' })
  @IsOptional()
  @IsIn(['pending', 'all'])
  status?: 'pending' | 'all';
}

export class QuoteTransferDto extends ResolveTransferRecipientDto {
  @ApiProperty()
  @IsMongoId()
  purpose_id: string;

  @ApiProperty({ description: 'Amount in kobo', example: 5000000 })
  @IsInt()
  @Min(1)
  amount_kobo: number;

  @ApiPropertyOptional({
    description: 'A short note the recipient sees on their statement',
    example: 'Invoice 204',
  })
  @IsOptional()
  @Transform(cleanNote)
  @IsString()
  @MaxLength(TRANSFER_NARRATION_MAX_LENGTH)
  narration?: string;
}
