import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsEmail,
  IsEnum,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { IdentityType } from '../../auth/schemas/registration-session.schema';
import {
  OrganisationType,
  TYPE_DETAIL_MAX_LENGTH,
  TYPE_DETAIL_MIN_LENGTH,
} from '../schemas/merchant.schema';
import {
  BUSINESS_PASSWORD_PATTERN,
  IDENTITY_NUMBER_PATTERN,
  REGISTRATION_NUMBER_PATTERN,
} from '../../../common/constants/patterns';

// ─── Step 1 ───────────────────────────────────────────────────────────────────

export class MerchantInitiateEmailDto {
  @ApiProperty({ example: 'treasurer@gracechapel.org' })
  @IsEmail()
  email: string;
}

// ─── Step 2 ───────────────────────────────────────────────────────────────────

export class MerchantVerifyEmailDto {
  @ApiProperty({ example: 'treasurer@gracechapel.org' })
  @IsEmail()
  email: string;

  @ApiProperty({
    description: '6-digit numeric OTP sent to the email',
    example: '482910',
  })
  @IsString()
  @Length(6, 6, { message: 'OTP must be exactly 6 characters' })
  @Matches(/^\d{6}$/, { message: 'OTP must contain only digits' })
  otp: string;
}

// ─── Step 3 ───────────────────────────────────────────────────────────────────

/**
 * The director's BVN/NIN. No date of birth: SafeHaven's corporate account
 * only needs a validated identity, and the OTP to the BVN-linked phone is
 * what proves the director is who they say.
 */
export class MerchantSubmitIdentityDto {
  @ApiProperty({ enum: IdentityType, description: 'BVN or NIN' })
  @IsEnum(IdentityType)
  identity_type: IdentityType;

  @ApiProperty({
    description: '11-digit BVN or NIN number',
    example: '12345678901',
  })
  @IsString()
  @Length(11, 11, { message: 'Identity number must be exactly 11 digits' })
  @Matches(IDENTITY_NUMBER_PATTERN, { message: 'Identity number must contain only digits' })
  identity_number: string;
}

// ─── Step 4 ───────────────────────────────────────────────────────────────────

export class MerchantVerifyIdentityOtpDto {
  @ApiProperty({
    description:
      '6-digit OTP sent by SafeHaven to the BVN/NIN registered phone',
    example: '371048',
  })
  @IsString()
  @Length(6, 6, { message: 'OTP must be exactly 6 characters' })
  @Matches(/^\d{6}$/, { message: 'OTP must contain only digits' })
  otp: string;
}

// ─── Step 5 ───────────────────────────────────────────────────────────────────

export class MerchantAddressDto {
  @ApiProperty({ example: 'Lagos' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  state: string;

  @ApiProperty({ example: 'Ikeja' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  lga: string;

  @ApiProperty({ example: 'Ikeja' })
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  city: string;

  @ApiProperty({ example: '9 Allen Avenue' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  street: string;

  // Codes chosen from GET /locations (newer business app). The names above
  // are still sent and, without codes, matched to the lists by name.
  @ApiPropertyOptional({ example: 'NG' })
  @IsOptional()
  @IsString()
  @MaxLength(3)
  country_code?: string;

  @ApiPropertyOptional({ example: 'NG-LA' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  state_code?: string;

  @ApiPropertyOptional({ example: 'NG-LA-IKEJA' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lga_code?: string;

  @ApiPropertyOptional({ example: 'NG-LA-IKEJA-OJODU' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  city_code?: string;
}

export class MerchantOrganisationDto {
  @ApiProperty({ example: 'Grace Chapel Lagos' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @ApiProperty({
    enum: OrganisationType,
    example: OrganisationType.NON_PROFIT,
  })
  @IsEnum(OrganisationType, {
    message: 'Choose Profit / Business or Non-profit / Religious organisation',
  })
  type: OrganisationType;

  @ApiProperty({
    description: 'What the organisation is, in its own words',
    example: 'Church',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value,
  )
  @IsString({ message: 'Tell us what your organisation is' })
  @MinLength(TYPE_DETAIL_MIN_LENGTH, {
    message: 'Tell us what your organisation is',
  })
  @MaxLength(TYPE_DETAIL_MAX_LENGTH)
  type_detail: string;

  @ApiProperty({
    description:
      'CAC number: RC (incorporated) or BN (business name) + 5–8 digits',
    example: 'RC123456',
  })
  @IsString()
  @Matches(REGISTRATION_NUMBER_PATTERN, {
    message: 'Registration number must be an RC or BN number, e.g. RC123456',
  })
  registration_number: string;

  @ApiProperty({ type: MerchantAddressDto })
  @ValidateNested()
  @Type(() => MerchantAddressDto)
  address: MerchantAddressDto;
}

export class CompleteMerchantRegistrationDto {
  @ApiProperty({
    description:
      'Password (minimum 8 characters including letters and a number)',
    example: 'Secret123',
  })
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @Matches(BUSINESS_PASSWORD_PATTERN, {
    message: 'Password must include letters and at least one number',
  })
  password: string;

  @ApiProperty({
    description: 'Organisation contact phone, 0XXXXXXXXXX or +234XXXXXXXXXX',
    example: '08106454127',
  })
  @IsString()
  @Matches(/^(0\d{10}|\+234\d{10})$/, {
    message: 'Phone must be a Nigerian number, e.g. 08106454127',
  })
  phone: string;

  @ApiProperty({ type: MerchantOrganisationDto })
  @ValidateNested()
  @Type(() => MerchantOrganisationDto)
  organisation: MerchantOrganisationDto;

  @ApiPropertyOptional({
    description:
      "Someone's referral code (a BridgePay user's or another business's), if they referred this organisation",
    example: 'bpz2ju',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  referral_code?: string;
}
