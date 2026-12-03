import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { PayLinkPaymentsService } from '../services/pay-link-payments.service';

/** Share-link payments BridgePay collects and sends on to organisations. */
@ApiTags('Admin Pay Links')
@Controller('admin/pay-links')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@ApiBearerAuth()
export class AdminPayLinksController {
  constructor(private readonly payments: PayLinkPaymentsService) {}

  @Get('payments')
  @ApiOperation({
    summary:
      'Share-link payments, newest first, with what is still held in the collection account',
  })
  @ResponseMessage('Payments retrieved')
  list(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.payments.adminList({
      status,
      page: Number(page),
      limit: Number(limit),
    });
  }
}
