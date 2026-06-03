import { IsNotEmpty, IsObject } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class UpdateSettingDto {
  @ApiProperty({ description: 'The new value for the setting', type: Object })
  @IsNotEmpty()
  @IsObject()
  value: Record<string, any>;
}
