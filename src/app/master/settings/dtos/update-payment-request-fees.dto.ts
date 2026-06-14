import { IsArray, IsNotEmpty } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { FeeTier } from '../services/settings.service';

export class UpdatePaymentRequestFeesDto {
  @ApiProperty({ description: 'Array of fee tier objects', type: Array })
  @IsNotEmpty()
  @IsArray()
  value: FeeTier[];
}
