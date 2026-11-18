import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { PaginateModel } from 'mongoose';
import { Notification, NotificationDocument } from '../schemas/notification.schema';
import { CurrentUser } from '@common/decorators';
import { PaginationDto } from '@common/dtos/pagination.dto';
import { ResponseMessage } from '@common/interceptors/response.interceptor';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { NotificationService } from '../notification.service';
import { Patch, Param, Post, Body, HttpCode, HttpStatus, Headers } from '@nestjs/common';
import { UserRole } from '@common/enums/roles.enum';
import { WebPushService } from '../services/web-push.service';
import { WebPushSubscribeDto, WebPushUnsubscribeDto } from '../dtos/web-push.dto';

@ApiTags('Notifications')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('notifications')
export class NotificationsController {
  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: PaginateModel<NotificationDocument>,
    private readonly notificationService: NotificationService,
    private readonly webPushService: WebPushService,
  ) {}

  // ── Web Push (VAPID) ───────────────────────────────────────────────────────
  // Declared before ':id' so 'web-push' is never read as a notification id.

  @Get('web-push/public-key')
  @ApiOperation({ summary: 'VAPID public key for browser push subscriptions' })
  @ResponseMessage('Web push key retrieved')
  getWebPushPublicKey() {
    const publicKey = this.webPushService.getPublicKey();
    return { enabled: publicKey !== null, public_key: publicKey };
  }

  @Post('web-push/subscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Save this browser's push subscription" })
  @ResponseMessage('Web push subscription saved')
  async subscribeWebPush(
    @CurrentUser('id') ownerId: string,
    @CurrentUser('roles') roles: string[] | undefined,
    @Body() dto: WebPushSubscribeDto,
    @Headers('user-agent') userAgent?: string,
  ) {
    const ownerType = roles?.includes(UserRole.PAYMENT_ASSISTANT) ? 'assistant' : 'user';
    await this.webPushService.subscribe(ownerId, ownerType, dto, userAgent);
    return { subscribed: true };
  }

  @Post('web-push/unsubscribe')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "Remove this browser's push subscription" })
  @ResponseMessage('Web push subscription removed')
  async unsubscribeWebPush(
    @CurrentUser('id') ownerId: string,
    @Body() dto: WebPushUnsubscribeDto,
  ) {
    await this.webPushService.unsubscribe(ownerId, dto.endpoint);
    return { subscribed: false };
  }

  @Get()
  @ResponseMessage('Notifications retrieved successfully')
  async getNotifications(
    @CurrentUser('id') userId: string,
    @Query() paginationDto: PaginationDto,
  ) {
    const { page = 1, limit = 20 } = paginationDto;

    return await this.notificationModel.paginate(
      { receiver_id: userId },
      {
        page,
        limit,
        sort: { createdAt: -1 },
      },
    );
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Mark a notification as read' })
  @ResponseMessage('Notification marked as read')
  async markAsRead(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    return await this.notificationService.markAsRead(id, userId);
  }

  @Patch('mark-all-read')
  @ApiOperation({ summary: 'Mark all notifications as read' })
  @ResponseMessage('All notifications marked as read')
  async markAllRead(@CurrentUser('id') userId: string) {
    return await this.notificationService.markAllAsRead(userId);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Get total unread notifications count' })
  @ResponseMessage('Unread count retrieved successfully')
  async getUnreadCount(@CurrentUser('id') userId: string) {
    const count = await this.notificationService.getUnreadCount(userId);
    return { unreadCount: count };
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get a single notification by ID' })
  @ResponseMessage('Notification retrieved successfully')
  async getNotificationById(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
  ) {
    return await this.notificationService.getById(id, userId);
  }
}
