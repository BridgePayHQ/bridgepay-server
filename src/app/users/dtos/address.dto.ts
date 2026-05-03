import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MinLength } from 'class-validator';

export class UpdateAddressDto {
  @ApiProperty({
    description: 'Street address (e.g. 9, Gafaru Banire street)',
    example: '9, Gafaru Banire street',
  })
  @IsString()
  @MinLength(3)
  street: string;

  @ApiProperty({
    description: 'City (e.g. Egbeda)',
    example: 'Egbeda',
  })
  @IsString()
  @MinLength(2)
  city: string;

  @ApiProperty({
    description: 'Local Government Area (e.g. Alimosho)',
    example: 'Alimosho',
  })
  @IsString()
  @MinLength(2)
  lga: string;

  @ApiProperty({
    description: 'State (e.g. Lagos)',
    example: 'Lagos',
  })
  @IsString()
  @MinLength(2)
  state: string;

  @ApiProperty({
    description: 'Country (e.g. Nigeria)',
    example: 'Nigeria',
    default: 'Nigeria',
  })
  @IsString()
  @IsOptional()
  country?: string;

  @ApiPropertyOptional({
    description: 'Postal or Zip Code',
    example: '100001',
  })
  @IsString()
  @IsOptional()
  postal_code?: string;
}
