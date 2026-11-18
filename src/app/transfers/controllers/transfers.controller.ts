import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
  Request as NestRequest,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiHeader,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { ResponseMessage, HateoasLinks, Idempotent } from '@common/decorators';
import { IdempotencyInterceptor } from '@common/interceptors/idempotency.interceptor';
import { TransfersService } from '../services/transfers.service';
import { BankSuggestionsService } from '../services/bank-suggestions.service';
import {
  BankSuggestionsDto,
  ResolveRecipientDto,
  InitiateTransferDto,
  ConfirmTransferDto,
} from '../dtos/transfers.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
    roles: string[];
  };
}

@ApiTags('Transfers')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('transfers')
export class TransfersController {
  constructor(
    private readonly transfersService: TransfersService,
    private readonly bankSuggestionsService: BankSuggestionsService,
  ) {}

  @Get('banks')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get list of supported banks' })
  @ResponseMessage('Banks retrieved successfully')
  async getBanks() {
    return this.transfersService.getBanks();
  }

  @Post('bank-suggestions')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Find banks that hold an account number' })
  @ResponseMessage('Bank suggestions retrieved successfully')
  @HateoasLinks((_, req) => ({
    resolve: {
      href: `${req.protocol}://${req.get('host')}/api/v1/transfers/resolve`,
      method: 'POST',
      title: 'Confirm the account name at a bank',
    },
  }))
  async getBankSuggestions(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: BankSuggestionsDto,
  ) {
    return this.bankSuggestionsService.suggest(req.user.id, dto.account_number);
  }

  @Post('resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Resolve a transfer recipient by identifier' })
  @ResponseMessage('Recipient resolved successfully')
  @HateoasLinks((_, req) => ({
    initiate: {
      href: `${req.protocol}://${req.get('host')}/api/v1/transfers/initiate`,
      method: 'POST',
      title: 'Initiate a Book Transfer',
    },
  }))
  async resolveRecipient(@Body() dto: ResolveRecipientDto) {
    return this.transfersService.resolveRecipient(dto);
  }

  @Post('initiate')
  @ApiOperation({ summary: 'Initiate a pending book-to-book transfer' })
  @ApiHeader({
    name: 'X-Idempotency-Key',
    description: 'Client-generated UUID for exactly-once processing',
    required: true,
    example: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
  })
  @UseInterceptors(IdempotencyInterceptor)
  @Idempotent({ required: true })
  @ResponseMessage('Transfer initiated successfully')
  @HateoasLinks((data: { _id: string }, req) => ({
    confirm: {
      href: `${req.protocol}://${req.get('host')}/api/v1/transfers/confirm?transaction_id=${data._id}`,
      method: 'POST',
      title: 'Confirm Transfer with PIN',
    },
    resolve: {
      href: `${req.protocol}://${req.get('host')}/api/v1/transfers/resolve`,
      method: 'POST',
      title: 'Resolve Another Recipient',
    },
  }))
  async initiateTransfer(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: InitiateTransferDto,
  ) {
    const idempotencyKey = req.headers['x-idempotency-key'] as string;
    return this.transfersService.initiateTransfer(
      req.user.id,
      dto,
      idempotencyKey,
    );
  }

  @Post('confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm a pending transfer with transaction PIN' })
  @ResponseMessage('Transfer completed successfully')
  @HateoasLinks((_, req) => ({
    'recent-transactions': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/recent-transactions`,
      method: 'GET',
      title: 'View Recent Transactions',
    },
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'Go to Dashboard',
    },
    'new-transfer': {
      href: `${req.protocol}://${req.get('host')}/api/v1/transfers/resolve`,
      method: 'POST',
      title: 'Start a New Transfer',
    },
  }))
  async confirmTransfer(
    @NestRequest() req: AuthenticatedRequest,
    @Query('transaction_id') transactionId: string,
    @Body() dto: ConfirmTransferDto,
  ): Promise<Record<string, unknown>> {
    return this.transfersService.confirmTransfer(
      req.user.id,
      transactionId,
      dto,
    );
  }
}
