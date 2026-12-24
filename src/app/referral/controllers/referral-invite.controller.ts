import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { ReferralInviteService } from '../services/referral-invite.service';
import { platformFromUserAgent, type ReferralApp } from '../referral-link';
import { InstallClaimDto } from '../dtos/referral.dto';

const appFrom = (value: unknown): ReferralApp =>
  value === 'business' ? 'business' : 'personal';

/**
 * Referral links on phones (no sign-in): the link page sends a phone here on
 * its way to the store, and the app asks here on its first launch.
 */
@ApiTags('Referral')
@Controller('referral')
export class ReferralInviteController {
  constructor(private readonly invites: ReferralInviteService) {}

  @Get('go/:code')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @ApiOperation({
    summary:
      'Follow a referral link: note the click, then redirect to the app store (or the web sign-up)',
  })
  async go(
    @Param('code') code: string,
    @Query('app') app: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const url = await this.invites.follow(
      code,
      appFrom(app),
      platformFromUserAgent(req.headers['user-agent']),
      getUserIpAddress(req),
    );
    res.redirect(HttpStatus.FOUND, url);
  }

  @Post('install-claim')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary:
      "An iPhone app's first launch: the referral code from a link opened on this network",
  })
  @ResponseMessage('Install referral checked')
  async claim(@Body() dto: InstallClaimDto, @Req() req: Request) {
    const code = await this.invites.claim(appFrom(dto.app), getUserIpAddress(req));
    return { referral_code: code };
  }
}
