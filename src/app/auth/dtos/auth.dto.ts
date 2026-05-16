import { ApiProperty } from '@nestjs/swagger';
import { IsString, MinLength, IsNotEmpty, Length, Matches } from 'class-validator';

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
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'otp must be a 6-digit number' })
  otp: string;
}
