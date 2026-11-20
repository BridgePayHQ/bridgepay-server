import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, IsNotEmpty, IsIn, IsOptional, IsInt } from 'class-validator';
import { Type } from 'class-transformer';
import { INVITABLE_STAFF_ROLES, STAFF_ROLES, UserRole } from '@common/enums/roles.enum';

export class ColdInviteAdminDto {
  @ApiProperty({ example: 'John' })
  @IsNotEmpty()
  @IsString()
  firstname: string;

  @ApiProperty({ example: 'Doe' })
  @IsNotEmpty()
  @IsString()
  lastname: string;

  @ApiProperty({ example: 'admin@bridgepay.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ enum: STAFF_ROLES, example: UserRole.ADMIN })
  @IsIn(STAFF_ROLES, { message: 'Choose a staff role' })
  role: UserRole;

  @ApiProperty({ description: 'Secret for cold invitation' })
  @IsNotEmpty()
  @IsString()
  secret: string;
}

export class InviteAdminDto {
  @ApiProperty({ example: 'John' })
  @IsNotEmpty()
  @IsString()
  firstname: string;

  @ApiProperty({ example: 'Doe' })
  @IsNotEmpty()
  @IsString()
  lastname: string;

  @ApiProperty({ example: 'admin@bridgepay.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ enum: INVITABLE_STAFF_ROLES, example: UserRole.ADMIN })
  @IsIn(INVITABLE_STAFF_ROLES, { message: 'Choose a staff role' })
  role: UserRole;
}

export class DashboardAnalyticsQueryDto {
  @ApiProperty({ required: false, type: Number, example: 2026 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  year?: number;
}

export class SetLoginCodeDto {
  @ApiProperty({ example: '1234' })
  @IsString()
  @IsNotEmpty()
  code: string;
}

export class UpdateLoginCodeDto {
  @ApiProperty({ example: '1234' })
  @IsString()
  @IsNotEmpty()
  old_code: string;

  @ApiProperty({ example: '5678' })
  @IsString()
  @IsNotEmpty()
  new_code: string;
}

export class AdminLoginVerifyDto {
  @ApiProperty({ example: 'admin@example.com' })
  @IsNotEmpty()
  @IsString()
  identity: string;

  @ApiProperty({ example: 'login_code', enum: ['login_code', 'otp'] })
  @IsString()
  @IsNotEmpty()
  method: 'login_code' | 'otp';

  @ApiProperty({ example: '1234' })
  @IsString()
  @IsNotEmpty()
  code: string;
}

export class UpdateAdminProfileDto {
  @ApiProperty({ required: false, example: 'John' })
  @IsOptional()
  @IsString()
  firstname?: string;

  @ApiProperty({ required: false, example: 'Doe' })
  @IsOptional()
  @IsString()
  lastname?: string;
}
