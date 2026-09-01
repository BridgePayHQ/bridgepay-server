import { IsBoolean, IsOptional } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class UpdateNotificationPreferencesDto {
  @ApiPropertyOptional({ description: 'Enable or disable all Expo mobile push notifications' })
  @IsOptional()
  @IsBoolean()
  mobile_push_enabled?: boolean;

  @ApiPropertyOptional({ description: 'Enable or disable push (WebSocket) notifications' })
  @IsOptional()
  @IsBoolean()
  push_enabled?: boolean;

  @ApiPropertyOptional({ description: 'Enable or disable email notifications' })
  @IsOptional()
  @IsBoolean()
  email_enabled?: boolean;

  @ApiPropertyOptional({ description: 'Enable or disable product update alerts (features, KYC, account events)' })
  @IsOptional()
  @IsBoolean()
  product_updates?: boolean;

  @ApiPropertyOptional({ description: 'Enable or disable transaction alerts (credits and debits)' })
  @IsOptional()
  @IsBoolean()
  transaction_alerts?: boolean;
}
