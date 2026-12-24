import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import {
  FEE_REFUND_APPROVE_ROLES,
  REVENUE_COLLECT_ROLES,
  REVENUE_ROLES,
} from '@common/enums/roles.enum';
import { REVENUE_COLLECT_NOW_EVENT } from '@common/constants/fee-collection';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import {
  CollectNowDto,
  DecideFeeRefundDto,
  FeeCollectionsQueryDto,
  FeeRefundsQueryDto,
  OwedFeesQueryDto,
  RejectFeeRefundDto,
  RequestFeeRefundDto,
} from '../dtos/admin-revenue.dto';
import { FeeCollectionService } from '../services/fee-collection.service';
import { FeeRefundService } from '../services/fee-refund.service';
import { FeeCollectionTrigger } from '../schemas/fee-collection.schema';

/**
 * The admin Revenue page beyond the overview (GET /admin/revenue): fees
 * owed and not yet collected, the nightly collections, "Collect now", and
 * refunds of fees collected on payments that were reversed later.
 */
@ApiTags('Admin Revenue')
@Controller('admin/revenue')
@UseGuards(JwtAuthGuard, RolesGuard)
@ApiBearerAuth()
export class AdminFeesController {
  constructor(
    private readonly collections: FeeCollectionService,
    private readonly refunds: FeeRefundService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Owed and collections ─────────────────────────────────────────────────

  @Get('owed')
  @Roles(...REVENUE_ROLES)
  @ApiOperation({
    summary:
      'Fees owed on completed payments, not yet collected (the next collection), with totals',
  })
  @ResponseMessage('Owed fees retrieved')
  owed(@Query() query: OwedFeesQueryDto) {
    return this.collections.owed(query);
  }

  @Get('collections')
  @Roles(...REVENUE_ROLES)
  @ApiOperation({
    summary: 'Fee collections (one per customer per run), newest first',
  })
  @ResponseMessage('Fee collections retrieved')
  listCollections(@Query() query: FeeCollectionsQueryDto) {
    return this.collections.list(query);
  }

  @Get('collections/:id')
  @Roles(...REVENUE_ROLES)
  @ApiOperation({
    summary: 'One fee collection with the transactions it covered',
  })
  @ResponseMessage('Fee collection retrieved')
  collection(@Param('id') id: string) {
    return this.collections.detail(id);
  }

  @Post('collect')
  @Roles(...REVENUE_COLLECT_ROLES)
  @ApiOperation({
    summary:
      'Collect owed fees now: everyone (customers and organisations) or one customer',
    description:
      'Also retries failed collections at once. Safe to run twice: a fee is only ever collected once.',
  })
  @ResponseMessage('Collection run')
  async collect(
    @CurrentUser('id') adminId: string,
    @Body() dto: CollectNowDto,
  ) {
    const customers = await this.collections.collect({
      trigger: FeeCollectionTrigger.MANUAL,
      userId: dto.user_id,
      by: adminId,
    });
    if (!dto.user_id && customers.started) {
      // Organisations are swept in the background (it can take a while).
      this.eventEmitter.emit(REVENUE_COLLECT_NOW_EVENT, { by: adminId });
    }
    return {
      ...customers,
      businesses_started: !dto.user_id && customers.started,
      message: customers.started
        ? `${customers.collections} collection${customers.collections === 1 ? '' : 's'} sent`
        : 'A collection is already running; try again in a minute',
    };
  }

  @Post('collections/:id/retry')
  @Roles(...REVENUE_COLLECT_ROLES)
  @ApiOperation({ summary: 'Retry a failed fee collection now' })
  @ResponseMessage('Fee collection retried')
  retryCollection(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.collections.retryNow(id, adminId);
  }

  // ─── Fee refunds ──────────────────────────────────────────────────────────

  @Get('fee-refunds/due')
  @Roles(...REVENUE_ROLES)
  @ApiOperation({
    summary:
      'Reversed payments whose collected fee is due back, with any open request',
  })
  @ResponseMessage('Fee refunds due retrieved')
  refundsDue(@Query() query: FeeRefundsQueryDto) {
    return this.refunds.due(query);
  }

  @Get('fee-refunds')
  @Roles(...REVENUE_ROLES)
  @ApiOperation({ summary: 'Fee refund requests and their outcome' })
  @ResponseMessage('Fee refunds retrieved')
  listRefunds(@Query() query: FeeRefundsQueryDto) {
    return this.refunds.list(query);
  }

  @Post('fee-refunds')
  @Roles(...REVENUE_COLLECT_ROLES)
  @ApiOperation({
    summary:
      'Request a fee refund (an Admin or Super Admin who did not request it approves it)',
  })
  @ResponseMessage('Fee refund requested')
  requestRefund(
    @CurrentUser('id') adminId: string,
    @Body() dto: RequestFeeRefundDto,
  ) {
    return this.refunds.request(dto.transaction_id, adminId, dto.note);
  }

  @Post('fee-refunds/:id/approve')
  @Roles(...FEE_REFUND_APPROVE_ROLES)
  @ApiOperation({
    summary:
      'Approve a fee refund: the fee is sent from the revenue account to the customer',
  })
  @ResponseMessage('Fee refund approved')
  approveRefund(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: DecideFeeRefundDto,
  ) {
    return this.refunds.approve(id, adminId, dto.note);
  }

  @Post('fee-refunds/:id/reject')
  @Roles(...FEE_REFUND_APPROVE_ROLES)
  @ApiOperation({ summary: 'Reject a fee refund, saying why' })
  @ResponseMessage('Fee refund rejected')
  rejectRefund(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: RejectFeeRefundDto,
  ) {
    return this.refunds.reject(id, adminId, dto.note);
  }

  @Post('fee-refunds/:id/retry')
  @Roles(...FEE_REFUND_APPROVE_ROLES)
  @ApiOperation({ summary: 'Send a failed fee refund again' })
  @ResponseMessage('Fee refund retried')
  retryRefund(@CurrentUser('id') adminId: string, @Param('id') id: string) {
    return this.refunds.retry(id, adminId);
  }
}
