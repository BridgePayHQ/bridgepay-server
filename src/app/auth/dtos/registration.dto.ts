import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MinLength,
} from 'class-validator';
import { AccountType, IdentityType } from '../schemas/registration-session.schema';
import { IDENTITY_NUMBER_PATTERN } from '../../../common/constants/patterns';

// ─── Step 1 ───────────────────────────────────────────────────────────────────

export class InitiateEmailDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiPropertyOptional({ example: 'BRIDGE123' })
  @IsOptional()
  @IsString()
  referral_code?: string;
}

// ─── Step 2 ───────────────────────────────────────────────────────────────────

export class VerifyEmailDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ description: '6-digit numeric OTP sent to the email', example: '482910' })
  @IsString()
  @Length(6, 6, { message: 'OTP must be exactly 6 characters' })
  @Matches(/^\d{6}$/, { message: 'OTP must contain only digits' })
  otp: string;
}

// ─── Step 3 ───────────────────────────────────────────────────────────────────

export class SubmitIdentityDto {
  /**
   * Deprecated and ignored: this signup always creates a personal account
   * (businesses sign up in the Business app). Still accepted so older app
   * builds that send it are not rejected.
   */
  @ApiPropertyOptional({ enum: AccountType, deprecated: true, description: 'Deprecated and ignored: always a personal account. Businesses sign up in the BridgePay Business app.' })
  @IsOptional()
  @IsEnum(AccountType)
  account_type?: AccountType;

  @ApiProperty({ enum: IdentityType, description: 'BVN or NIN' })
  @IsEnum(IdentityType)
  identity_type: IdentityType;

  @ApiProperty({ description: '11-digit BVN or NIN number', example: '12345678901' })
  @IsString()
  @Length(11, 11, { message: 'Identity number must be exactly 11 digits' })
  @Matches(IDENTITY_NUMBER_PATTERN, { message: 'Identity number must contain only digits' })
  identity_number: string;

  @ApiProperty({ description: 'Date of birth (YYYY-MM-DD)', example: '1990-05-15' })
  @IsDateString({}, { message: 'Date of birth must be a valid ISO date (YYYY-MM-DD)' })
  dob: string;
}

// ─── Step 4 ───────────────────────────────────────────────────────────────────

export class VerifyIdentityOtpDto {
  @ApiProperty({
    description: '6-digit OTP sent by SafeHaven to the BVN/NIN registered phone',
    example: '371048',
  })
  @IsString()
  @Length(6, 6, { message: 'OTP must be exactly 6 characters' })
  @Matches(/^\d{6}$/, { message: 'OTP must contain only digits' })
  otp: string;
}

// ─── Step 6 ───────────────────────────────────────────────────────────────────

export class CompleteRegistrationDto {
  @ApiProperty({ description: 'Account password (minimum 8 characters, 1 uppercase, 1 lowercase, 1 number, 1 special character)', example: 'MyS3cureP@ss' })
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&#])[A-Za-z\d@$!%*?&#]{8,}$/, {
    message: 'Password must contain at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special character',
  })
  password: string;
}
