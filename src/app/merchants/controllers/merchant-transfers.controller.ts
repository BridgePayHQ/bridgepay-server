import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  ApiBearerAuth,
  ApiHeader,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantTransfersService } from '../services/merchant-transfers.service';
import { MerchantBeneficiariesService } from '../services/merchant-beneficiaries.service';
import { CreateWithdrawalDto } from '../dtos/ledger.dto';
import {
  CreateTransferRequestDto,
  DeclineTransferRequestDto,
  QuoteTransferDto,
  ResolveTransferRecipientDto,
  TransferRequestsQueryDto,
} from '../dtos/transfers.dto';
import { TransferRequestsService } from '../services/transfer-requests.service';

/** Transfers to other accounts, for every organisation type. */
@ApiTags('Merchant Transfers')
@Controller('merchant/transfers')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantTransfersController {
  constructor(
    private readonly transfersService: MerchantTransfersService,
    private readonly beneficiaries: MerchantBeneficiariesService,
    private readonly requests: TransferRequestsService,
  ) {}

  @Get('banks')
  @ApiOperation({
    summary: 'Banks an organisation can send to, BridgePay first',
  })
  @ResponseMessage('Banks retrieved')
  async banks(@CurrentUser('id') staffId: string) {
    return this.transfersService.getBanks(staffId);
  }

  @Get('tiers')
  @ApiOperation({
    summary:
      'Account tiers: the limits of each level and which one this organisation is on',
  })
  @ResponseMessage('Account tiers retrieved')
  async tiers(@CurrentUser('id') staffId: string) {
    return this.transfersService.tiers(staffId);
  }

  @Get('beneficiaries')
  @ApiOperation({
    summary: 'Accounts this organisation has sent to, most recent first',
  })
  @ResponseMessage('Saved recipients retrieved')
  async savedRecipients(@CurrentUser('id') staffId: string) {
    return this.beneficiaries.list(staffId);
  }

  @Delete('beneficiaries/:id')
  @ApiOperation({ summary: 'Forget a saved recipient' })
  @ResponseMessage('Saved recipient removed')
  async removeSavedRecipient(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.beneficiaries.remove(staffId, id);
  }

  @Post('resolve')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm who owns an account before sending' })
  @ResponseMessage('Recipient confirmed')
  async resolve(
    @CurrentUser('id') staffId: string,
    @Body() dto: ResolveTransferRecipientDto,
  ) {
    return this.transfersService.resolve(staffId, dto);
  }

  @Post('quote')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Price a transfer and confirm the recipient (valid 10 minutes)',
  })
  @ResponseMessage('Quote ready')
  async quote(
    @CurrentUser('id') staffId: string,
    @Body() dto: QuoteTransferDto,
  ) {
    return this.transfersService.quote(staffId, dto);
  }

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({
    name: 'X-Idempotency-Key',
    required: true,
    description: 'Unique per attempt; the same key never pays out twice',
  })
  @ApiOperation({
    summary: 'Confirm a transfer quote with the passcode and send it',
  })
  @ResponseMessage('Transfer submitted')
  async create(
    @CurrentUser('id') staffId: string,
    @Body() dto: CreateWithdrawalDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
  ) {
    if (
      !idempotencyKey ||
      idempotencyKey.length < 8 ||
      idempotencyKey.length > 128
    ) {
      throw new CustomException(
        'X-Idempotency-Key header is required (8–128 characters)',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.IDEMPOTENCY_KEY_MISSING,
      );
    }
    return this.transfersService.create(staffId, dto, idempotencyKey);
  }

  // ─── Requests: an approver asks, someone who can send approves ────────────

  @Get('requests')
  @ApiOperation({
    summary: 'Transfer requests, newest first (?status=pending for the queue)',
  })
  @ResponseMessage('Transfer requests retrieved')
  async listRequests(
    @CurrentUser('id') staffId: string,
    @Query() query: TransferRequestsQueryDto,
  ) {
    return this.requests.list(staffId, query.status ?? 'all');
  }

  @Get('requests/:id')
  @ApiOperation({ summary: 'One transfer request' })
  @ResponseMessage('Transfer request retrieved')
  async getRequest(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.requests.get(staffId, id);
  }

  @Post('requests')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Ask for a transfer (approver): turns a quote into a request for a Super Admin, admin or treasurer',
  })
  @ResponseMessage('Transfer sent for approval')
  async createRequest(
    @CurrentUser('id') staffId: string,
    @Body() dto: CreateTransferRequestDto,
  ) {
    return this.requests.create(staffId, dto);
  }

  @Post('requests/:id/quote')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Price a request for approval; confirming the quote (POST /merchant/transfers) approves and sends it',
  })
  @ResponseMessage('Quote ready')
  async quoteRequest(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.transfersService.quoteRequest(staffId, id);
  }

  @Post('requests/:id/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a request (Super Admin, admin or treasurer)' })
  @ResponseMessage('Transfer request declined')
  async declineRequest(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
    @Body() dto: DeclineTransferRequestDto,
  ) {
    return this.requests.decline(staffId, id, dto.reason);
  }

  @Post('requests/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Withdraw your own request while it waits' })
  @ResponseMessage('Transfer request cancelled')
  async cancelRequest(
    @CurrentUser('id') staffId: string,
    @Param('id') id: string,
  ) {
    return this.requests.cancel(staffId, id);
  }
}
