import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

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
