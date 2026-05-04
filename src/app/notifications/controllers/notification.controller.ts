import { Controller, Get, Query } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { PaginateModel } from 'mongoose';
import { Notification, NotificationDocument } from '../schemas/notification.schema';
import { CurrentUser } from '@common/decorators';
import { PaginationDto } from '@common/dtos/pagination.dto';
import { ResponseMessage } from '@common/interceptors/response.interceptor';

@Controller('notifications')
export class NotificationsController {
  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: PaginateModel<NotificationDocument>,
  ) {}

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
}
