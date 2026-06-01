import { IsOptional, IsString, IsEnum } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { UserStatus } from '@common/enums/status.enum';
import { UserRole } from '@common/enums/roles.enum';
import { PaginationDto } from '@common/dtos/pagination.dto';

export class GetAdminsDto extends PaginationDto {
  @ApiPropertyOptional({
    description: 'Search by email, firstname, or lastname',
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by admin status',
    enum: UserStatus,
  })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({
    description: 'Filter by admin role',
    enum: UserRole,
  })
  @IsOptional()
  @IsEnum(UserRole)
  role?: UserRole;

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
