import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Matches, MinLength, IsOptional, IsEnum } from 'class-validator';
import { EmploymentStatus } from '../schemas/user.schema';

export class SetUsernameDto {
  @ApiProperty({
    description: 'Desired username (e.g. olatilewa123)',
    example: 'olatilewa123',
  })
  @IsString()
  @MinLength(3, { message: 'Username must be at least 3 characters' })
  @Matches(/^[a-zA-Z0-9_]+$/, {
    message: 'Username can only contain letters, numbers, and underscores',
  })
  username: string;
}

export class UpdateProfileDto {
  @ApiPropertyOptional({
    enum: EmploymentStatus,
    description: 'Employment status',
    example: EmploymentStatus.EMPLOYED,
  })
  @IsOptional()
  @IsEnum(EmploymentStatus)
  employment_status?: EmploymentStatus;

  @ApiPropertyOptional({
    description: 'Profile picture file object',
  })
  @IsOptional()
  profilePicture?: Record<string, any>;
}
