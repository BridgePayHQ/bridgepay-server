import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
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
  @ApiOperation({ summary: 'Get assistant dashboard — balance, USD equivalent, account info' })
  @ResponseMessage('Dashboard data fetched')
  async getDashboard(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantService.getDashboard(req.user.id);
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
}
