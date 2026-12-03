import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Public, ResponseMessage } from '@common/decorators';
import { PurposeShareService } from '../services/purpose-share.service';

/**
 * The public side of a pocket's share link: what the payment page shows.
 * No sign-in: anyone holding the link may read it.
 */
@ApiTags('Pay Links')
@Controller('pay-links')
@Public()
export class PayLinksController {
  constructor(private readonly share: PurposeShareService) {}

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
}
