import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Body,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsInt,
  IsMongoId,
  IsString,
  MaxLength,
  IsOptional,
  Max,
  Min,
} from 'class-validator';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantsService } from '../services/merchants.service';
import { MerchantNotificationsService } from '../services/merchant-notifications.service';
import { MerchantPushService } from '../services/merchant-push.service';

class NotificationsQueryDto {
  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 30;
}

class ClearNotificationsDto {
  @ApiPropertyOptional({
    type: [String],
    description: 'Notifications to clear; omit to clear every one you can see',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsMongoId({ each: true })
  ids?: string[];
}

class PushTokenDto {
  @ApiPropertyOptional({ example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]' })
  @IsString()
  @MaxLength(200)
  token: string;
}

/** The bell on Home: what happened to the organisation, newest first. */
@ApiTags('Merchant Notifications')
@Controller('merchant/notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantNotificationsController {
  constructor(
    private readonly merchantsService: MerchantsService,
    private readonly notificationsService: MerchantNotificationsService,
    private readonly push: MerchantPushService,
  ) {}

  @Post('push-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Register this phone's Expo push token" })
  @ResponseMessage('Push token saved')
  async registerPushToken(
    @CurrentUser('id') staffId: string,
    @Body() body: PushTokenDto,
  ) {
    await this.push.registerToken(staffId, body.token);
    return null;
  }

  @Post('push-token/remove')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Stop pushing to this phone (on sign-out)' })
  @ResponseMessage('Push token removed')
  async removePushToken(
    @CurrentUser('id') staffId: string,
    @Body() body: PushTokenDto,
  ) {
    await this.push.removeToken(staffId, body.token);
    return null;
  }

  @Get()
  @ApiOperation({
    summary:
      'Notifications for the organisation and the signed-in staff member',
  })
  @ResponseMessage('Notifications retrieved')
  async list(
    @CurrentUser('id') staffId: string,
    @Query() query: NotificationsQueryDto,
  ) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    return this.notificationsService.list(
      merchant._id.toString(),
      staffId,
      query.page,
      query.limit,
    );
  }

  @Patch('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark every notification read' })
  @ResponseMessage('All notifications marked read')
  async markAllRead(@CurrentUser('id') staffId: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    return this.notificationsService.markAllRead(
      merchant._id.toString(),
      staffId,
    );
  }

  @Post('clear')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Clear notifications from your list (others still see theirs)',
  })
  @ResponseMessage('Notifications cleared')
  async clear(
    @CurrentUser('id') staffId: string,
    @Body() body: ClearNotificationsDto,
  ) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    return this.notificationsService.clear(
      merchant._id.toString(),
      staffId,
      body.ids,
    );
  }

  @Patch(':id/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one notification read' })
  @ResponseMessage('Notification marked read')
  async markRead(@CurrentUser('id') staffId: string, @Param('id') id: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    return this.notificationsService.markRead(
      merchant._id.toString(),
      staffId,
      id,
    );
  }
}
