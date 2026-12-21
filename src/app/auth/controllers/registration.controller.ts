import {
  Body,
  Controller,
  Get,
  Post,
  Req,
  Res,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { getUserIpAddress } from '@common/utils/request.util';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ResponseMessage, HateoasLinks } from '@common/decorators';
import { RegistrationService } from '../services/registration.service';
import {
  InitiateEmailDto,
  VerifyEmailDto,
  SubmitIdentityDto,
  VerifyIdentityOtpDto,
  CompleteRegistrationDto,
} from '../dtos/registration.dto';
import {
  RegistrationSessionGuard,
  RequireRegistrationStep,
} from '../guards/registration-session.guard';
import type { RegistrationRequest } from '../guards/registration-session.guard';
import { RegistrationStep } from '../schemas/registration-session.schema';

/**
 * Multi-step account registration flow (PERSONAL accounts).
 *
 * ┌───────┬───────────────────────────────────┬────────────────────────────────────┐
 * │ Step  │ Endpoint                          │ What happens                       │
 * ├───────┼───────────────────────────────────┼────────────────────────────────────┤
 * │  1    │ POST /auth/register               │ Send email OTP                     │
 * │  2    │ POST /auth/register/verify-email  │ Verify OTP → receive sessionToken  │
 * │  3    │ POST /auth/register/identity      │ Submit BVN/NIN → SafeHaven OTP     │
 * │  4    │ POST /auth/register/identity/verify│ Validate phone OTP + DOB check   │
 * │  5    │ GET  /auth/register/identity/preview│ Review confirmed identity data   │
 * │  6    │ POST /auth/register/complete      │ Set password → account created     │
 * └───────┴───────────────────────────────────┴────────────────────────────────────┘
 *
 * Steps 3–6 require the `sessionToken` (from step 2) as a Bearer token.
 */
@ApiTags('Registration')
@Controller('auth/register')
export class RegistrationController {
  constructor(private readonly registrationService: RegistrationService) {}

  // ─── Step 1 ────────────────────────────────────────────────────────────────

  @Post()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 1 — Initiate registration',
    description:
      'Submit an email address to start registration. A 6-digit OTP is sent to that address. ' +
      'Calling this endpoint again for the same email resends the OTP and resets any progress.',
  })
  @ResponseMessage('Registration initiated. OTP sent to your email address.')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register/verify-email`,
      method: 'POST',
      title: 'Verify Email OTP',
    },
  }))
  async initiateEmailVerification(
    @Body() dto: InitiateEmailDto,
  ): Promise<null> {
    await this.registrationService.initiateEmailVerification(
      dto.email,
      dto.referral_code,
    );
    return null;
  }

  // ─── Step 2 ────────────────────────────────────────────────────────────────

  @Post('verify-email')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 2 — Verify email OTP',
    description:
      'Submit the OTP received by email. On success, a `sessionToken` is returned. ' +
      'Include it as `Authorization: Bearer <sessionToken>` in steps 3–6.',
  })
  @ResponseMessage(
    'Email verified successfully — you can now proceed with identity verification',
  )
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register/identity`,
      method: 'POST',
      title: 'Submit Identity (BVN/NIN)',
    },
  }))
  async verifyEmail(@Body() dto: VerifyEmailDto) {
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
    summary: 'Step 3 — Submit BVN / NIN',
    description:
      'Provide identity type, the 11-digit number, and date of birth. ' +
      'SafeHaven will look up the identity and send an OTP to the registered phone number. ' +
      'Re-submitting this step triggers a new SafeHaven OTP (useful if the previous one expired).',
  })
  @ResponseMessage(
    'Identity submitted — OTP sent to your registered phone number',
  )
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register/identity/verify`,
      method: 'POST',
      title: 'Verify Identity OTP',
    },
  }))
  async submitIdentity(
    @Req() req: RegistrationRequest,
    @Body() dto: SubmitIdentityDto,
  ): Promise<{ providerMessage?: string }> {
    return this.registrationService.submitIdentity(
      req.registrationSession,
      dto.identity_type,
      dto.identity_number,
      dto.dob,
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
    summary: 'Step 4 — Verify identity OTP',
    description:
      'Submit the OTP sent to the phone number linked to your BVN/NIN. ' +
      'The date of birth you entered in step 3 is validated against SafeHaven records.',
  })
  @ResponseMessage('Identity verified successfully')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register/identity/preview`,
      method: 'GET',
      title: 'Preview Confirmed Identity',
    },
  }))
  async verifyIdentityOtp(
    @Req() req: RegistrationRequest,
    @Body() dto: VerifyIdentityOtpDto,
  ): Promise<null> {
    await this.registrationService.verifyIdentityOtp(
      req.registrationSession,
      dto.otp,
    );
    return null;
  }

  // ─── Step 5 ────────────────────────────────────────────────────────────────

  @Get('identity/preview')
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_VERIFIED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Step 5 — Preview confirmed identity',
    description:
      'Returns the name and date of birth confirmed by SafeHaven. ' +
      'Display this to the user so they can confirm it is correct before setting a password.',
  })
  @ResponseMessage('Confirmed identity data retrieved successfully')
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/register/complete`,
      method: 'POST',
      title: 'Complete Registration',
    },
  }))
  getIdentityPreview(@Req() req: RegistrationRequest) {
    return this.registrationService.getIdentityPreview(req.registrationSession);
  }

  // ─── Step 6 ────────────────────────────────────────────────────────────────

  @Post('complete')
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_VERIFIED)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Step 6 — Complete registration',
    description:
      'Set a password to finalise account creation. ' +
      'Returns an access token and basic user profile on success.',
  })
  @ResponseMessage('Account created successfully. Welcome to BridgePay!')
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  async completeRegistration(
    @Req() req: RegistrationRequest,
    @Body() dto: CompleteRegistrationDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ipAddress = getUserIpAddress(req);
    const userAgent = req.headers['user-agent'] ?? 'unknown';

    const { refreshToken, ...rest } =
      await this.registrationService.completeRegistration(
        req.registrationSession,
        dto.password,
        ipAddress,
        userAgent,
      );

    // Set refresh token in HttpOnly cookie
    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    return rest;
  }
}
