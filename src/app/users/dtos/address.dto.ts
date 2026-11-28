import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * An address as the forms send it: codes from GET /locations (preferred), or
 * names (older apps). Every part is checked on the server against the
 * place lists (src/app/locations/address-places.ts); a part with no list
 * (a city outside Lagos, a district outside Nigeria) is typed.
 */
export class UpdateAddressDto {
  @ApiPropertyOptional({ example: '9, Gafaru Banire street' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  street?: string;

  @ApiPropertyOptional({ description: 'Typed city / area (when not chosen from a list)', example: 'Egbeda' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ description: 'Chosen city / LCDA', example: 'NG-LA-ALIMOSHO-EGBE-IDIMU' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city_code?: string;

  @ApiPropertyOptional({ description: 'LGA / district name (older apps, or typed where there is no list)', example: 'Alimosho' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lga?: string;

  @ApiPropertyOptional({ example: 'NG-LA-ALIMOSHO' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lga_code?: string;

  @ApiPropertyOptional({ description: 'State name (older apps)', example: 'Lagos' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @ApiPropertyOptional({ example: 'NG-LA' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  state_code?: string;

  @ApiPropertyOptional({ example: 'Nigeria', default: 'Nigeria' })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  country?: string;

  @ApiPropertyOptional({ example: 'NG', default: 'NG' })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  country_code?: string;

  @ApiPropertyOptional({ example: '100001' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  postal_code?: string;
}
