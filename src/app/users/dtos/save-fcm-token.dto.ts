import { IsString, ValidateIf } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';

export class SaveFcmTokenDto {
  @ApiProperty({
    description: 'Expo push token for the device. Pass null to clear.',
    nullable: true,
    example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]',
  })
  @ValidateIf((o: { fcmToken: unknown }) => o.fcmToken !== null)
  @IsString()
  fcmToken: string | null;
}
