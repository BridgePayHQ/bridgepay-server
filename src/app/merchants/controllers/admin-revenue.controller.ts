import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { RevenueReportService } from '../services/revenue-report.service';

/** What BridgePay's fees have brought into the revenue account. */
@ApiTags('Admin Revenue')
@Controller('admin/revenue')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@ApiBearerAuth()
export class AdminRevenueController {
  constructor(private readonly revenue: RevenueReportService) {}

  @Get()
  @ApiOperation({
    summary:
      'Fees collected into the revenue account (24 hours, 7 days, 30 days, all time), what is still waiting, and recent collections',
  })
  @ResponseMessage('Revenue retrieved')
  report() {
    return this.revenue.report();
  }

  @Post('email')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Send the revenue email now (normally 08:00 Lagos, on days money was collected, and every Monday)',
  })
  @ResponseMessage('Revenue email run')
  sendEmail() {
    return this.revenue.sendEmail({ weekly: false });
  }
}
