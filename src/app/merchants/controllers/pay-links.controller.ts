import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, ResponseMessage } from '@common/decorators';
import { PurposeShareService } from '../services/purpose-share.service';
import { PayLinkPaymentsService } from '../services/pay-link-payments.service';
import { CreatePayLinkPaymentDto } from '../dtos/pay-link-payment.dto';

/**
 * The public side of a pocket's share link: what the payment page shows.
 * No sign-in: anyone holding the link may read it.
 */
@ApiTags('Pay Links')
@Controller('pay-links')
@Public()
export class PayLinksController {
  constructor(
    private readonly share: PurposeShareService,
    private readonly payments: PayLinkPaymentsService,
  ) {}

  @Get(':token')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'The organisation, pocket, account number and narration code behind a share link',
  })
  @ResponseMessage('Payment link retrieved')
  read(@Param('token') token: string) {
    return this.share.publicLink(token);
  }

  @Get(':token/progress')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'What the pocket has raised, for the box on the organisation’s website; only when it turned that on',
  })
  @ResponseMessage('Progress retrieved')
  progress(@Param('token') token: string) {
    return this.share.publicProgress(token);
  }

  @Post(':token/payments')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ default: { limit: 6, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'An account number made for one payment of the given amount; no narration needed',
  })
  @ResponseMessage('Account number ready')
  createPayment(
    @Param('token') token: string,
    @Body() dto: CreatePayLinkPaymentDto,
  ) {
    return this.payments.create(token, dto.amount_kobo);
  }

  @Get(':token/payments/:reference')
  @Throttle({ default: { limit: 40, ttl: 60_000 } })
  @ApiOperation({ summary: 'Whether a payment has arrived' })
  @ResponseMessage('Payment retrieved')
  paymentStatus(
    @Param('token') token: string,
    @Param('reference') reference: string,
  ) {
    return this.payments.status(token, reference);
  }
}
