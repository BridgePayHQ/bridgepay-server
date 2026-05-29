import { IsOptional, IsString, IsEnum } from 'class-validator';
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
