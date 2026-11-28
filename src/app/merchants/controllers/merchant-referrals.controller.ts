import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { ReferralService } from '../../referral/services/referral.service';
import { MerchantsService } from '../services/merchants.service';

/**
 * The business app's Referrals screen: the organisation's own referral code
 * (to refer people or other businesses), who it referred, and the
 * commissions paid into its General pocket.
 */
@ApiTags('Merchant Referrals')
@Controller('merchant/referrals')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantReferralsController {
  constructor(
    private readonly merchants: MerchantsService,
    private readonly referrals: ReferralService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Referral code, referrals and commission earned' })
  @ResponseMessage('Referrals retrieved')
  async dashboard(@CurrentUser('id') staffId: string) {
    const { merchant } = await this.merchants.getContext(staffId);
    return this.referrals.getMerchantDashboard(merchant._id.toString());
  }

  @Get('earnings')
  @ApiOperation({ summary: 'Commissions paid, newest first' })
  @ResponseMessage('Earnings retrieved')
  async earnings(
    @CurrentUser('id') staffId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const { merchant } = await this.merchants.getContext(staffId);
    return this.referrals.getEarnings(
      merchant._id.toString(),
      Math.max(1, Number(page) || 1),
      Math.min(50, Math.max(1, Number(limit) || 20)),
    );
  }
}
