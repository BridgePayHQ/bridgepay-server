import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import { KYC_REVIEW_ROLES } from '@common/enums/roles.enum';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { SettlementAccountService } from '../services/settlement-account.service';
import {
  AdminSettlementRequestsQueryDto,
  ApproveSettlementRequestDto,
  RejectSettlementRequestDto,
  RequestSettlementAccountDto,
} from '../dtos/settlement-account.dto';

/** Settings → Settlement account: the Super Admin names where payouts go. */
@ApiTags('Merchant Settlement Account')
@Controller('merchant/settlement-account')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class SettlementAccountController {
  constructor(private readonly settlement: SettlementAccountService) {}

  @Get()
  @ApiOperation({
    summary:
      'The settlement account, the CAC name it must match, any request waiting for review, and recent requests',
  })
  @ResponseMessage('Settlement account retrieved')
  async get(@CurrentUser('id') staffId: string) {
    return this.settlement.get(staffId);
  }

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60 * 60_000 } })
  @ApiOperation({
    summary: 'Ask for a new settlement account (Super Admin only)',
    description:
      'Name enquiry, then the account name must match the CAC name: if not, the request is declined at once (`decision: declined`). If it matches it waits for BridgePay operations (`decision: pending_review`). The current account keeps working until the new one is approved.',
  })
  @ResponseMessage('Settlement account checked')
  async request(
    @CurrentUser('id') staffId: string,
    @Body() dto: RequestSettlementAccountDto,
  ) {
    return this.settlement.request(staffId, dto);
  }

  @Delete('request')
  @ApiOperation({
    summary: 'Withdraw the request waiting for review (Super Admin only)',
  })
  @ResponseMessage('Settlement request cancelled')
  async cancel(@CurrentUser('id') staffId: string) {
    return this.settlement.cancel(staffId);
  }
}

/** BridgePay operations: the manual check on settlement accounts. */
@ApiTags('Admin Settlement Requests')
@Controller('admin/settlement-requests')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(...KYC_REVIEW_ROLES)
@ApiBearerAuth()
export class AdminSettlementRequestsController {
  constructor(private readonly settlement: SettlementAccountService) {}

  @Get()
  @ApiOperation({
    summary:
      'Settlement account requests (filter by status, e.g. pending_review, or organisation)',
  })
  @ResponseMessage('Settlement requests retrieved')
  async list(@Query() query: AdminSettlementRequestsQueryDto) {
    return this.settlement.adminList(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One settlement account request' })
  @ResponseMessage('Settlement request retrieved')
  async get(@Param('id') id: string) {
    return this.settlement.adminGet(id);
  }

  @Patch(':id/approve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve: it becomes the settlement account',
    description:
      'Runs name enquiry again and refuses if the account is no longer in the CAC name.',
  })
  @ResponseMessage('Settlement account approved')
  async approve(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ApproveSettlementRequestDto,
  ) {
    return this.settlement.approve(id, adminId, dto.note);
  }

  @Patch(':id/reject')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reject, with a reason the organisation sees' })
  @ResponseMessage('Settlement request rejected')
  async reject(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: RejectSettlementRequestDto,
  ) {
    return this.settlement.reject(id, adminId, dto.note);
  }
}
