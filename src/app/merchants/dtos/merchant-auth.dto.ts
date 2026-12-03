import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEmail,
  IsOptional,
  IsString,
  Length,
  Matches,
  MinLength,
  MaxLength,
} from 'class-validator';
import {
  BIOMETRIC_SECRET_PATTERN,
  BUSINESS_PASSWORD_PATTERN,
} from '../../../common/constants/patterns';

export class MerchantLoginDto {
  @ApiProperty({ example: 'treasurer@gracechapel.org' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'Secret123' })
  @IsString()
  @MinLength(1)
  password: string;
}

export class MerchantForgotPasswordDto {
  @ApiProperty({ example: 'treasurer@gracechapel.org' })
  @IsEmail()
  email: string;
}

export class MerchantResetPasswordDto {
  @ApiProperty({ description: 'Single-use token from the emailed reset link' })
  @IsString()
  @Length(64, 64, { message: 'Invalid reset token' })
  token: string;

  @ApiProperty({
    description:
      'New password (minimum 8 characters including letters and a number)',
    example: 'Secret123',
  })
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @Matches(BUSINESS_PASSWORD_PATTERN, {
    message: 'Password must include letters and at least one number',
  })
  password: string;
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export class SetMerchantPasscodeDto {
  @ApiPropertyOptional({
    description: 'Required when changing an existing passcode',
    example: '1234',
  })
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}$/, { message: 'Passcode must be 4 digits' })
  current_pin?: string;

  @ApiProperty({ example: '4321' })
  @IsString()
  @Matches(/^\d{4}$/, { message: 'Passcode must be 4 digits' })
  new_pin: string;
}

/** A forgotten passcode: proven with the account password instead. */
export class ResetMerchantPasscodeDto {
  @ApiProperty({ description: 'The account password', example: 'Secret123' })
  @IsString()
  @MinLength(1, { message: 'Enter your password' })
  password: string;

  @ApiProperty({ example: '4321' })
  @IsString()
  @Matches(/^\d{4}$/, { message: 'Passcode must be 4 digits' })
  new_pin: string;
}

export class SetPushNotificationsDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  enabled: boolean;
}

// ─── Biometric sign-in (device credential) ────────────────────────────────────

export class EnableBiometricDto {
  @ApiPropertyOptional({ example: 'iPhone 15' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  device_name?: string;
}

export class BiometricLoginDto {
  @ApiProperty({ example: '6abd…' })
  @IsString()
  @MaxLength(64)
  credential_id: string;

  @ApiProperty({ description: '64 hex characters' })
  @IsString()
  @Matches(BIOMETRIC_SECRET_PATTERN, { message: 'Invalid credential' })
  secret: string;
}

export class DisableBiometricDto {
  @ApiProperty({ example: '6abd…' })
  @IsString()
  @MaxLength(64)
  credential_id: string;

  @ApiProperty({ description: 'The current secret on the phone (64 hex characters): only the phone holding the credential can turn it off.' })
  @IsString()
  @Matches(BIOMETRIC_SECRET_PATTERN, { message: 'Invalid credential' })
  secret: string;
}
