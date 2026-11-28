import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class ProposePricingDto {
  @ApiProperty({
    description:
      'The whole fee schedule (see GET /admin/pricing `defaults` for its shape). Checked in full on the server.',
  })
  @IsObject()
  schedule: Record<string, unknown>;

  @ApiPropertyOptional({
    description: 'When it takes effect once approved; empty = on approval.',
    example: '2026-12-01T00:00:00+01:00',
  })
  @IsOptional()
  @IsISO8601()
  effective_from?: string;

  @ApiProperty({
    description: 'Why the prices change',
    example: 'SafeHaven raised its NIP fee',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  note: string;
}

export class RejectPricingDto {
  @ApiProperty({ example: 'Tier 2 fee should stay at ₦10' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  reason: string;
}
