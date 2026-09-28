import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantsService } from '../services/merchants.service';
import { MerchantNotificationsService } from '../services/merchant-notifications.service';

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

/** The bell on Home: what happened to the organisation, newest first. */
@ApiTags('Merchant Notifications')
@Controller('merchant/notifications')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantNotificationsController {
  constructor(
    private readonly merchantsService: MerchantsService,
    private readonly notificationsService: MerchantNotificationsService,
  ) {}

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
