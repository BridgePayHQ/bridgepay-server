import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsNumberString,
  IsString,
  Length,
  Matches,
  MinLength,
} from 'class-validator';

// ─── Password DTOs ───────────────────────────────────────────────────────────

export class ForgotPasswordDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;
}

export class ResetPasswordDto {
  @ApiProperty({ example: 'user@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ description: '6-digit OTP sent to email', example: '123456' })
  @IsString()
  @Length(6, 6)
  @IsNumberString()
  otp: string;

  @ApiProperty({ description: 'New password', example: 'NewSecret123!' })
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/, {
    message: 'Password must contain at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special character',
  })
  password: string;
}

export class ChangePasswordDto {
  @ApiProperty({ example: 'OldSecret123!' })
  @IsString()
  @MinLength(8)
  old_password: string;

  @ApiProperty({ example: 'NewSecret123!' })
  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^a-zA-Z\d]).{8,}$/, {
    message: 'Password must contain at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special character',
  })
  new_password: string;
}

// ─── PIN DTOs ────────────────────────────────────────────────────────────────

export class CreatePinDto {
  @ApiProperty({ description: '4-digit transaction PIN', example: '1234' })
  @IsString()
  @Length(4, 4)
  @IsNumberString()
  pin: string;
}

export class VerifyPinDto {
  @ApiProperty({ description: '4-digit transaction PIN', example: '1234' })
  @IsString()
  @Length(4, 4)
  @IsNumberString()
  pin: string;
}

export class ChangePinDto {
  @ApiProperty({
    description: 'Current 4-digit transaction PIN',
    example: '1234',
  })
  @IsString()
  @Length(4, 4)
  @IsNumberString()
  old_pin: string;

  @ApiProperty({ description: 'New 4-digit transaction PIN', example: '5678' })
  @IsString()
  @Length(4, 4)
  @IsNumberString()
  new_pin: string;
}

export class ResetPinDto {
  @ApiProperty({ description: '6-digit OTP sent to email', example: '123456' })
  @IsString()
  @Length(6, 6)
  @IsNumberString()
  otp: string;

  @ApiProperty({ description: 'New 4-digit transaction PIN', example: '5678' })
  @IsString()
  @Length(4, 4)
  @IsNumberString()
  new_pin: string;
}
