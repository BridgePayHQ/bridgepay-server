import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class DeleteMerchantAccountDto {
  @ApiProperty({ description: 'The account password, to confirm' })
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password: string;

  @ApiPropertyOptional({ example: 'We are moving to another provider.' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class DeclineClosureDto {
  @ApiProperty({
    example: 'A refund to a donor is still open. Contact support to settle it.',
  })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;
}
