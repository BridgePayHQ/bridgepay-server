import { ApiProperty } from '@nestjs/swagger';
import { IsString, IsNotEmpty, Length, Matches } from 'class-validator';

export class VerifyTotpSetupDto {
  @ApiProperty({ example: '123456', description: '6-digit code from authenticator app' })
  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'token must be exactly 6 digits' })
  token: string;
}

export class DisableTotpDto {
  @ApiProperty({ example: 'MyS3cureP@ss', description: 'Current account password to confirm identity' })
  @IsString()
  @IsNotEmpty({ message: 'Password is required' })
  password: string;
}

export class RegenerateBackupCodesDto {
  @ApiProperty({ example: '123456', description: '6-digit TOTP code to confirm identity' })
  @IsString()
  @IsNotEmpty()
  @Length(6, 6)
  @Matches(/^\d{6}$/, { message: 'token must be exactly 6 digits' })
  token: string;
}
