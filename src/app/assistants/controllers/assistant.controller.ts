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
  Request as NestRequest,
  UseGuards,
  Headers,
} from '@nestjs/common';
import { ApiOperation, ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AssistantService } from '../services/assistant.service';
import {
  ResolveAccountDto,
  InitiateWithdrawalDto,
  ConfirmWithdrawalDto,
  AddCardDto,
  SavePayoutAccountDto,
  CommissionsQueryDto,
  InitiateCommissionWithdrawalDto,
} from '../dtos/assistant.dto';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; roles: string[] };
}

@ApiTags('Assistant Dashboard')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('assistants')
export class AssistantController {
  constructor(private readonly assistantService: AssistantService) {}

  @Get('dashboard')
  @ApiOperation({ summary: 'Get assistant dashboard — stats, balance, account info' })
  @ResponseMessage('Dashboard data fetched')
  async getDashboard(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.getDashboard(req.user.id);
  }

  @Patch('me/status')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle assistant online/offline status' })
  @ResponseMessage('Status updated')
  async updateStatus(
    @NestRequest() req: AuthenticatedRequest,
    @Body() body: { is_online: boolean },
  ) {
    return this.assistantService.toggleOnlineStatus(req.user.id, body.is_online);
  }

  @Patch('notification-preferences')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Update assistant notification preferences' })
  @ResponseMessage('Notification preferences updated successfully')
  async updateNotificationPreferences(
    @NestRequest() req: AuthenticatedRequest,
    @Body() body: Partial<{ push_enabled: boolean; email_enabled: boolean; product_updates: boolean; transaction_alerts: boolean }>,
  ) {
    return this.assistantService.updateNotificationPreferences(req.user.id, body);
  }

  @Get('transactions/recent')
  @ApiOperation({ summary: 'Get last 10 transactions (commissions + withdrawals)' })
  @ResponseMessage('Recent transactions fetched')
  async getRecentTransactions(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.getRecentTransactions(req.user.id);
  }

  @Get('transfers/banks')
  @ApiOperation({ summary: 'Get list of supported banks for withdrawal' })
  @ResponseMessage('Banks fetched')
  async getBanks() {
    return this.assistantService.getBanks();
  }

  @Post('transfers/resolve')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve recipient account name' })
  @ResponseMessage('Account resolved')
  async resolveAccount(@Body() dto: ResolveAccountDto) {
    return this.assistantService.resolveAccount(dto);
  }

  @Post('transfers/initiate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate withdrawal — creates PENDING transaction' })
  @ResponseMessage('Withdrawal initiated')
  async initiateWithdrawal(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: InitiateWithdrawalDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
  ) {
    return this.assistantService.initiateWithdrawal(req.user.id, dto, idempotencyKey);
  }

  // ─── Cards ─────────────────────────────────────────────────────────────────

  @Get('cards')
  @ApiOperation({ summary: 'List saved payment cards' })
  @ResponseMessage('Cards fetched')
  async getCards(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.getCards(req.user.id);
  }

  @Post('cards')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Save a new payment card (max 5)' })
  @ResponseMessage('Card saved')
  async addCard(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: AddCardDto,
  ) {
    return this.assistantService.addCard(req.user.id, dto);
  }

  @Delete('cards/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove a saved card' })
  @ResponseMessage('Card removed')
  async removeCard(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') cardId: string,
  ) {
    return this.assistantService.removeCard(req.user.id, cardId);
  }

  @Post('transfers/confirm')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm withdrawal with PIN — executes SafeHaven transfer' })
  @ResponseMessage('Withdrawal successful')
  async confirmWithdrawal(
    @NestRequest() req: AuthenticatedRequest,
    @Query('transaction_id') transactionId: string,
    @Body() dto: ConfirmWithdrawalDto,
  ) {
    return this.assistantService.confirmWithdrawal(req.user.id, transactionId, dto);
  }

  // ─── Commissions ───────────────────────────────────────────────────────────

  @Get('commissions')
  @ApiOperation({ summary: 'Get commission history + stats + payout account' })
  @ResponseMessage('Commissions fetched')
  async getCommissions(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: CommissionsQueryDto,
  ) {
    return this.assistantService.getCommissions(req.user.id, query);
  }

  // ─── Payout Account ────────────────────────────────────────────────────────

  @Get('payout-account')
  @ApiOperation({ summary: 'Get linked payout bank account' })
  @ResponseMessage('Payout account fetched')
  async getPayoutAccount(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.getPayoutAccount(req.user.id);
  }

  @Post('payout-account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Link a payout bank account' })
  @ResponseMessage('Payout account saved')
  async savePayoutAccount(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: SavePayoutAccountDto,
  ) {
    return this.assistantService.savePayoutAccount(req.user.id, dto);
  }

  @Delete('payout-account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Remove linked payout account' })
  @ResponseMessage('Payout account removed')
  async deletePayoutAccount(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.deletePayoutAccount(req.user.id);
  }

  // ─── Commission Withdrawal ─────────────────────────────────────────────────

  @Post('commissions/withdraw/initiate')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate a commission withdrawal to linked payout account' })
  @ResponseMessage('Withdrawal initiated')
  async initiateCommissionWithdrawal(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: InitiateCommissionWithdrawalDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
  ) {
    return this.assistantService.initiateCommissionWithdrawal(req.user.id, dto, idempotencyKey);
  }

  @Post('commissions/withdraw/confirm/:transactionId')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm commission withdrawal with PIN' })
  @ResponseMessage('Withdrawal successful')
  async confirmCommissionWithdrawal(
    @NestRequest() req: AuthenticatedRequest,
    @Param('transactionId') transactionId: string,
    @Body() dto: ConfirmWithdrawalDto,
  ) {
    return this.assistantService.confirmCommissionWithdrawal(req.user.id, transactionId, dto);
  }
}
