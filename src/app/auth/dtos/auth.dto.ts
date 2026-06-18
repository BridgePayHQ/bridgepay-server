import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty, Length, Matches } from 'class-validator';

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
