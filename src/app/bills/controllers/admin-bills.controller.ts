import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { BillCommissionQueryDto } from '../dtos/bills.dto';
import { BillsService } from '../services/bills.service';

/** What SafeHaven really charged for bills, and the commission left over. */
@ApiTags('Admin Bills')
@Controller('admin/bills')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.FINANCE_ANALYST,
  UserRole.FINANCE_MANAGER,
)
@ApiBearerAuth()
export class AdminBillsController {
  constructor(private readonly billsService: BillsService) {}

  @Get('commission')
  @ApiOperation({
    summary: 'Bill commission for a month, by bill type and provider',
    description:
      "Completed bills: face value, what SafeHaven debited and the commission (face value not debited), from SafeHaven's transaction record. Bills paid before recording started count as not recorded (recorded_bills).",
  })
  commission(@Query() query: BillCommissionQueryDto) {
    return this.billsService.commissionSummary(query.month);
  }
}
