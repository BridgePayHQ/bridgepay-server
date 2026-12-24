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
import { IsEnum, IsInt, IsOptional, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { ResolveSavingsMoveDto } from '../dtos/savings.dto';
import { SavingsAdminService } from '../services/savings-admin.service';
import { LedgerReconciliationService } from '../services/ledger-reconciliation.service';
import { ReconciliationStatus } from '../schemas/ledger-reconciliation.schema';

class ReconciliationQueryDto {
  @IsOptional()
  @IsEnum(ReconciliationStatus)
  status?: ReconciliationStatus;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;
}

@ApiTags('Admin Savings')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class AdminSavingsController {
  constructor(
    private readonly admin: SavingsAdminService,
    private readonly reconciliation: LedgerReconciliationService,
  ) {}

  @Get('users/:id/savings')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'A user’s available vs saved balance, goals and recent moves' })
  @ResponseMessage('User savings retrieved')
  userSavings(@Param('id') userId: string) {
    return this.admin.userSavings(userId);
  }

  @Get('savings/reconciliation')
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiOperation({
    summary: 'Ledger reconciliation results',
    description: 'SafeHaven vs wallet + savings + unswept penalties + in flight, per user per day. Filter with ?status=mismatch.',
  })
  @ResponseMessage('Reconciliation results retrieved')
  listReconciliation(@Query() query: ReconciliationQueryDto) {
    return this.reconciliation.list(query);
  }

  @Post('savings/reconciliation/users/:id')
  // Customer Support too: a check that records what it finds; it moves no
  // money (settling a stuck move below stays with admins).
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'Reconcile one user now' })
  @ResponseMessage('User reconciled')
  reconcileUser(@Param('id') userId: string) {
    return this.reconciliation.reconcileUser(userId);
  }

  @Post('savings/moves/:id/resolve')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiOperation({
    summary: 'Settle a stuck savings move (audited)',
    description: 'resume: finish its steps. fail: close a move whose legs never ran.',
  })
  @ResponseMessage('Savings move resolved')
  resolveMove(
    @CurrentUser('id') adminId: string,
    @Param('id') moveId: string,
    @Body() dto: ResolveSavingsMoveDto,
  ) {
    return this.admin.resolveMove(adminId, moveId, dto);
  }
}
