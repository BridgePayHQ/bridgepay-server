import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import {
  RetryPayLinkPaymentDto,
  SettlePayLinkPaymentDto,
} from '../dtos/pay-link-payment.dto';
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

  @Post('payments/:id/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'A payment in review: ask SafeHaven about the last attempt, then finish it or send it on again',
  })
  @ResponseMessage('Payment checked')
  retry(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: RetryPayLinkPaymentDto,
  ) {
    return this.payments.adminRetry(id, adminId, {
      confirmNotSent: dto.confirm_not_sent,
      note: dto.note,
    });
  }

  @Post('payments/:id/settle')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'A payment in review that was paid to the business by hand: close it, with how it was paid',
  })
  @ResponseMessage('Payment closed')
  settle(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: SettlePayLinkPaymentDto,
  ) {
    return this.payments.adminSettleByHand(id, adminId, dto.note);
  }
}
