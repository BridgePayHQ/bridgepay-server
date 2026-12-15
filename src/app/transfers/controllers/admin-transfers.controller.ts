import {
  Body,
  Controller,
  Get,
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
  FeeSweepQueryDto,
  HeldTransfersQueryDto,
  ResolveHeldTransferDto,
} from '../dtos/admin-transfers.dto';
import { TransferSettlementService } from '../services/transfer-settlement.service';
import { ConsumerFeeSweepService } from '../services/consumer-fee-sweep.service';

@ApiTags('Admin Transfers')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class AdminTransfersController {
  constructor(
    private readonly settlement: TransferSettlementService,
    private readonly feeSweeps: ConsumerFeeSweepService,
  ) {}

  @Get('transfers/held')
  // Read-only for support (a customer's stuck transfer); resolving stays with admins.
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({
    summary: 'Consumer transfers holding money while SafeHaven’s answer is awaited',
    description: 'PROCESSING bank/book transfers, oldest first. ?needs_review=true for those flagged for a person.',
  })
  @ResponseMessage('Held transfers retrieved')
  listHeld(@Query() query: HeldTransfersQueryDto) {
    return this.settlement.listHeld(query);
  }

  @Post('transfers/:id/resolve')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({
    summary: 'Settle a held transfer after checking it with SafeHaven (audited)',
    description: 'completed: SafeHaven paid it. failed: it was not paid; the held money is returned to the wallet.',
  })
  @ResponseMessage('Transfer resolved')
  resolve(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ResolveHeldTransferDto,
  ) {
    return this.settlement.resolve(adminId, id, dto.outcome, dto.note);
  }

  @Get('fee-sweeps')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Consumer transfer fee sweeps (fee_sweeps)' })
  @ResponseMessage('Fee sweeps retrieved')
  listFeeSweeps(@Query() query: FeeSweepQueryDto) {
    return this.feeSweeps.list(query);
  }

  @Post('fee-sweeps/:id/retry')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({ summary: 'Retry a failed fee sweep now' })
  @ResponseMessage('Fee sweep retried')
  retryFeeSweep(@Param('id') id: string) {
    return this.feeSweeps.retryNow(id);
  }
}
