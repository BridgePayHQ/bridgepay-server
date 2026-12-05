import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsOptional, Length, Matches, MaxLength } from 'class-validator';
import { BIOMETRIC_SECRET_PATTERN } from '../../../common/constants/patterns';

/**
 * Step 1: Identity Check
 * Accepts either an email or a phone number.
 */
export class LoginCheckDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Email or mobile number of the user',
  })
  @IsNotEmpty({ message: 'Identity is required' })
  @IsString()
  identity: string;
}

/**
 * Step 2: Authenticate (Password)
 */
export class LoginAuthenticateDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsNotEmpty({ message: 'Identity is required' })
  @IsString()
  identity: string;

  @ApiProperty({ example: 'MyS3cureP@ss' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  password: string;
}

/**
 * Step 3: 2FA Verification
 */
export class LoginVerifyDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsNotEmpty({ message: 'Identity is required' })
  @IsString()
  identity: string;

  @ApiProperty({ example: 'MyS3cureP@ss' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  password: string;

  @ApiProperty({ example: 'pin', enum: ['pin', 'otp', 'totp', 'backup'] })
  @IsString()
  @IsNotEmpty({ message: 'Verification method is required' })
  method: 'pin' | 'otp' | 'totp' | 'backup';

  @ApiProperty({ example: '1234' })
  @IsString()
  @IsNotEmpty({ message: 'Verification code is required' })
  code: string;
}

/**
 * Request Email OTP
 */
export class LoginRequestOtpDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsNotEmpty({ message: 'Identity is required' })
  @IsString()
  identity: string;

  @ApiProperty({ example: 'MyS3cureP@ss' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  password: string;
}

/**
 * Step 3: Admin OTP Verification (Admin Login Only)
 */
export class LoginOtpVerifyDto {
  @ApiProperty({ example: 'admin@example.com' })
  @IsNotEmpty({ message: 'Identity is required' })
  @IsString()
  identity: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit number' })
  otp: string;
}

// ─── Fingerprint / Face ID sign-in ─────────────────────────────────────────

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
