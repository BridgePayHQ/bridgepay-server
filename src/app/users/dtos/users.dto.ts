import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, Matches, MinLength, IsOptional, IsEnum, IsNotEmpty, IsNumber, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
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

export class ProfilePicturePayloadDto {
  @IsString()
  @IsNotEmpty()
  url: string;

  @IsString()
  @IsNotEmpty()
  key: string;

  @IsNumber()
  @IsOptional()
  size?: number;

  @IsString()
  @IsOptional()
  original_name?: string;

  @IsString()
  @IsOptional()
  mime_type?: string;
}

export class UpdateProfilePictureDto {
  @ApiProperty({
    description: 'Profile picture file object from storage service',
    type: ProfilePicturePayloadDto,
  })
  @ValidateNested()
  @Type(() => ProfilePicturePayloadDto)
  @IsNotEmpty()
  profilePicture: ProfilePicturePayloadDto;
}
