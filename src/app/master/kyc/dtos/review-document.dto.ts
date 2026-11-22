import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsMongoId,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';
import { VerificationStatus } from '../schemas/kyc-document.schema';

const DECISIONS = [VerificationStatus.APPROVED, VerificationStatus.REJECTED];

export class ReviewKycDocumentDto {
  @ApiProperty({ enum: DECISIONS })
  @IsIn(DECISIONS, { message: 'Choose approve or reject' })
  status: VerificationStatus.APPROVED | VerificationStatus.REJECTED;

  @ApiPropertyOptional({
    example: 'The photo is blurry and the name cannot be read.',
    description: 'Required to reject. Why the document was not accepted; shown to the customer.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  @ApiPropertyOptional({
    example: 'Upload a clear photo of the front of your ID in good light.',
    description: 'Required to reject. What the customer should do next; shown to the customer.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  next_step?: string;
}

export class BatchReviewKycDocumentsDto extends ReviewKycDocumentDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(100)
  @IsMongoId({ each: true })
  documentIds: string[];
}
