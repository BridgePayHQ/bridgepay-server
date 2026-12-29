import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { HateoasLinks, Public, ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { MerchantRegistrationService } from '../services/merchant-registration.service';
import {
  CompleteMerchantRegistrationDto,
  MerchantInitiateEmailDto,
  MerchantSubmitIdentityDto,
  MerchantVerifyEmailDto,
  MerchantVerifyIdentityOtpDto,
} from '../dtos/merchant-registration.dto';
import {
  RegistrationSessionGuard,
  RequireRegistrationStep,
} from '../../auth/guards/registration-session.guard';
import type { RegistrationRequest } from '../../auth/guards/registration-session.guard';
import { RegistrationStep } from '../../auth/schemas/registration-session.schema';
import { MERCHANT_REFRESH_COOKIE } from './merchant-auth.controller';

/**
 * Organisation (merchant) registration.
 *
 * ┌──────┬───────────────────────────────────────────┬────────────────────────────────────────────┐
 * │ Step │ Endpoint                                  │ What happens                               │
 * ├──────┼───────────────────────────────────────────┼────────────────────────────────────────────┤
 * │  1   │ POST merchant/register/email-code         │ Send email OTP                             │
 * │  2   │ POST merchant/register/verify-email       │ Verify OTP → receive sessionToken          │
 * │  3   │ POST merchant/register/identity           │ Director's BVN/NIN → SafeHaven OTP         │
 * │  4   │ POST merchant/register/identity/verify    │ Validate phone OTP → director's record     │
 * │  5   │ POST merchant/register                    │ Password + organisation → account created  │
 * └──────┴───────────────────────────────────────────┴────────────────────────────────────────────┘
 *
 * Steps 3–5 require the `sessionToken` (from step 2) as a Bearer token; the
 * controller is otherwise public (no account exists yet).
 */
@ApiTags('Merchant Registration')
@Controller('merchant/register')
@Public()
export class MerchantRegistrationController {
  constructor(
    private readonly registrationService: MerchantRegistrationService,
  ) {}

  // ─── Step 1 ────────────────────────────────────────────────────────────────

  @Post('email-code')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 1 — Send email verification code',
    description:
      'Starts (or restarts) organisation registration for an email address and emails a 6-digit code. ' +
      'Calling it again resends the code and resets any identity progress.',
  })
  @ResponseMessage('Code sent to your email address.')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/merchant/register/verify-email`,
      method: 'POST',
      title: 'Verify email code',
    },
  }))
  async initiateEmailVerification(
    @Body() dto: MerchantInitiateEmailDto,
  ): Promise<null> {
    await this.registrationService.initiateEmailVerification(dto.email);
    return null;
  }

  // ─── Step 2 ────────────────────────────────────────────────────────────────

  @Post('verify-email')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 2 — Verify email code',
    description:
      'Returns a `sessionToken`; send it as `Authorization: Bearer <sessionToken>` for steps 3–5.',
  })
  @ResponseMessage('Email confirmed')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/merchant/register/identity`,
      method: 'POST',
      title: "Submit a director's BVN/NIN",
    },
  }))
  async verifyEmail(@Body() dto: MerchantVerifyEmailDto) {
    return this.registrationService.verifyEmail(dto.email, dto.otp);
  }

  // ─── Step 3 ────────────────────────────────────────────────────────────────

  @Post('identity')
  // Each call is a paid SafeHaven lookup; IdentityLookupLimitsService caps
  // them per email, number, IP and day. This only stops bursts.
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.EMAIL_VERIFIED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Step 3 — Submit a director's BVN / NIN",
    description:
      'SafeHaven looks the identity up and texts an OTP to the phone linked to it. ' +
      'Re-submitting sends a fresh OTP.',
  })
  @ResponseMessage('OTP sent to the phone linked to this identity')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/merchant/register/identity/verify`,
      method: 'POST',
      title: 'Verify identity OTP',
    },
  }))
  async submitIdentity(
    @Req() req: RegistrationRequest,
    @Body() dto: MerchantSubmitIdentityDto,
  ) {
    return this.registrationService.submitIdentity(
      req.registrationSession,
      dto.identity_type,
      dto.identity_number,
      getUserIpAddress(req),
    );
  }

  // ─── Step 4 ────────────────────────────────────────────────────────────────

  @Post('identity/verify')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_SUBMITTED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: "Step 4 — Verify the director's OTP",
    description:
      "Returns the director's record from SafeHaven for the app's confirm screen.",
  })
  @ResponseMessage('Identity confirmed')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/merchant/register`,
      method: 'POST',
      title: 'Complete registration',
    },
  }))
  async verifyIdentityOtp(
    @Req() req: RegistrationRequest,
    @Body() dto: MerchantVerifyIdentityOtpDto,
  ) {
    return this.registrationService.verifyIdentityOtp(
      req.registrationSession,
      dto.otp,
    );
  }

  @Get('identity/preview')
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_VERIFIED)
  @ApiBearerAuth()
  @ApiOperation({ summary: "Step 4 (again) — The verified director's record" })
  @ResponseMessage('Identity retrieved')
  previewIdentity(@Req() req: RegistrationRequest) {
    return this.registrationService.previewIdentity(req.registrationSession);
  }

  // ─── Step 5 ────────────────────────────────────────────────────────────────

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_VERIFIED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Step 5 — Complete registration',
    description:
      'Creates the organisation, its Super Admin (the person who registers it), the default General purpose and the ' +
      'SafeHaven corporate sub-account, then signs the Super Admin in. The organisation starts as PENDING_APPROVAL; ' +
      'withdrawals unlock once operations approve it.',
  })
  @ResponseMessage('Account created')
  async completeRegistration(
    @Req() req: RegistrationRequest,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: CompleteMerchantRegistrationDto,
  ) {
    const { refreshToken, ...result } =
      await this.registrationService.completeRegistration(
        req.registrationSession,
        dto,
        getUserIpAddress(req),
        req.headers['user-agent'],
      );
    res.cookie('refresh_token', refreshToken, MERCHANT_REFRESH_COOKIE);
    return result;
  }
}
