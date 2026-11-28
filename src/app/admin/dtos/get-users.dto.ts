import { IsOptional, IsString, IsEnum, IsIn, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { UserStatus } from '@common/enums/status.enum';
import { PaginationDto } from '@common/dtos/pagination.dto';
import { TransactionFiltersDto } from '../../users/dtos/transactions-filter.dto';

export class GetUsersDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Search by email, firstname, or lastname',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by user status',
    enum: UserStatus,
  })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({
    description: 'Filter by start date (ISO string)',
  })
  @IsOptional()
  @IsString()
  startDate?: string;

  @ApiPropertyOptional({
    description: 'Filter by end date (ISO string)',
  })
  @IsOptional()
  @IsString()
  endDate?: string;

  // Where customers live (codes from GET /locations).

  @ApiPropertyOptional({ description: 'Country code', example: 'NG' })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  country_code?: string;

  @ApiPropertyOptional({ description: 'State code', example: 'NG-LA' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  state_code?: string;

  @ApiPropertyOptional({ description: 'LGA code', example: 'NG-LA-ALIMOSHO' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lga_code?: string;

  @ApiPropertyOptional({
    description: 'City / LCDA: a city code, or a typed city name (any case)',
    example: 'NG-LA-ALIMOSHO-EGBE-IDIMU',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;
}

export const LOCATION_LEVELS = ['country', 'state', 'lga', 'city'] as const;
export type LocationLevel = (typeof LOCATION_LEVELS)[number];

/** Customers counted by where they live, one level at a time. */
export class UserLocationsQueryDto {
  @ApiPropertyOptional({ enum: LOCATION_LEVELS, default: 'state' })
  @IsOptional()
  @IsIn(LOCATION_LEVELS)
  level?: LocationLevel;

  @ApiPropertyOptional({ description: 'Only this country', example: 'NG' })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  country_code?: string;

  @ApiPropertyOptional({ description: 'Only this state', example: 'NG-LA' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  state_code?: string;

  @ApiPropertyOptional({ description: 'Only this LGA', example: 'NG-LA-ALIMOSHO' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lga_code?: string;
}

export enum UserDetailsSection {
  ACCOUNT_INFO = 'account_info',
  BANK_INFO = 'bank_info',
  TRANSACTIONS = 'transactions',
}

export class GetUserByIdQueryDto extends TransactionFiltersDto {
  @ApiPropertyOptional({
    description: 'Section of user details to fetch',
    enum: UserDetailsSection,
    default: UserDetailsSection.ACCOUNT_INFO,
  })
  @IsOptional()
  @IsEnum(UserDetailsSection)
  section?: UserDetailsSection = UserDetailsSection.ACCOUNT_INFO;
}
