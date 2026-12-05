import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { REGISTRATION_NUMBER_PATTERN } from '../../../common/constants/patterns';

export class LinkCollectionAccountDto {
  @ApiProperty({
    description: "SafeHaven's _id for the sub-account",
    example: '65f1c2d3e4f5a6b7c8d9e0f1',
  })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{6,64}$/, {
    message: 'safehaven_id must be a SafeHaven account id',
  })
  safehaven_id: string;
}

export class CorrectRegistrationNumberDto {
  @ApiProperty({ example: 'RC1234567', description: 'RC or BN number as on the CAC certificate' })
  @IsString()
  @Matches(REGISTRATION_NUMBER_PATTERN, {
    message: 'Registration number must be an RC or BN number, e.g. RC123456',
  })
  registration_number: string;

  @ApiProperty({ example: 'Customer typed RC123465; certificate says RC123456.' })
  @IsString()
  @MinLength(5)
  @MaxLength(500)
  reason: string;
}
