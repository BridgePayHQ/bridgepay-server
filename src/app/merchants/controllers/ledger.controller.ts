import {
  Body,
  Controller,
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
import { DonationsService } from '../services/donations.service';
import { WithdrawalsService } from '../services/withdrawals.service';
import { MerchantsService } from '../services/merchants.service';
import { MerchantActivityService } from '../services/merchant-activity.service';
import {
  CreateWithdrawalDto,
  DonationsExportQueryDto,
  DonationsQueryDto,
  QuoteWithdrawalDto,
  TransactionsQueryDto,
} from '../dtos/ledger.dto';

/** Rows per page of the transaction history; same as the donations list. */
const TRANSACTIONS_PAGE_SIZE = 20;

@ApiTags('Merchant Donations')
@Controller('merchant/donations')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class DonationsController {
  constructor(private readonly donationsService: DonationsService) {}

  @Get()
  @ApiOperation({ summary: "A month's gifts, newest first, cursor-paged" })
  @ResponseMessage('Donations retrieved')
  async list(
    @CurrentUser('id') staffId: string,
    @Query() query: DonationsQueryDto,
  ) {
    return this.donationsService.list(staffId, query);
  }

  @Get('export')
  @ApiOperation({ summary: "A month's gifts as CSV text (MER-29)" })
  @ResponseMessage('Export ready')
  async exportCsv(
    @CurrentUser('id') staffId: string,
    @Query() query: DonationsExportQueryDto,
  ): Promise<string> {
    return this.donationsService.exportCsv(staffId, query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One gift with its fee, net amount and reference' })
  @ResponseMessage('Donation retrieved')
  async get(@CurrentUser('id') staffId: string, @Param('id') id: string) {
    return this.donationsService.get(staffId, id);
  }
}

@ApiTags('Merchant Transactions')
@Controller('merchant/transactions')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class TransactionsController {
  constructor(
    private readonly merchantsService: MerchantsService,
    private readonly activity: MerchantActivityService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      "A period's payments received and transfers sent (a month, chosen dates or all time), newest first, cursor-paged",
  })
  @ResponseMessage('Transactions retrieved')
  async list(
    @CurrentUser('id') staffId: string,
    @Query() query: TransactionsQueryDto,
  ) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    return this.activity.transactions(merchant._id.toString(), {
      range: this.activity.periodRange(query),
      direction: query.direction ?? 'all',
      cursor: query.cursor,
      limit: TRANSACTIONS_PAGE_SIZE,
    });
  }
}

@ApiTags('Merchant Withdrawals')
@Controller('merchant/withdrawals')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class WithdrawalsController {
  constructor(private readonly withdrawalsService: WithdrawalsService) {}

  @Get('overview')
  @ApiOperation({
    summary: 'Settlement account, withdrawable purposes and recent payouts',
  })
  @ResponseMessage('Overview retrieved')
  async overview(@CurrentUser('id') staffId: string) {
    return this.withdrawalsService.getOverview(staffId);
  }

  @Get(':id')
  @ApiOperation({ summary: 'One payout or transfer, e.g. for its receipt' })
  @ResponseMessage('Withdrawal retrieved')
  async getOne(@CurrentUser('id') staffId: string, @Param('id') id: string) {
    return this.withdrawalsService.get(staffId, id);
  }

  @Post('quote')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Price a payout and confirm the beneficiary (valid 10 minutes)',
  })
  @ResponseMessage('Quote ready')
  async quote(
    @CurrentUser('id') staffId: string,
    @Body() dto: QuoteWithdrawalDto,
  ) {
    return this.withdrawalsService.quote(staffId, dto);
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
    summary: 'Confirm a quote with the passcode and send the payout',
  })
  @ResponseMessage('Withdrawal submitted')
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
    return this.withdrawalsService.create(staffId, dto, idempotencyKey);
  }
}
