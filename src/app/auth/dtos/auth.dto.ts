import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength, IsNotEmpty } from 'class-validator';

/**
 * Step 1: Identity Check
 * Accepts either an email or a phone number.
 */
export class LoginCheckDto {
  @ApiProperty({
    example: 'user@example.com',
    description: 'Email or mobile number of the user',
  })
  @IsNotEmpty()
  @IsString()
  identity: string;
}

/**
 * Step 2: Authenticate (Password)
 */
export class LoginAuthenticateDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsNotEmpty()
  @IsString()
  identity: string;

  @ApiProperty({ example: 'MyS3cureP@ss' })
  @IsString()
  @MinLength(1)
  password: string;
}

/**
 * Step 3: OTP Verification
 */
export class LoginOtpVerifyDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsNotEmpty()
  @IsString()
  identity: string;

  @ApiProperty({ example: '123456' })
  @IsString()
  @IsNotEmpty()
  otp: string;
}

/** @deprecated Use LoginAuthenticateDto instead */
export class LoginDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'MyS3cureP@ss' })
  @IsString()
  @MinLength(1)
  password: string;
}
