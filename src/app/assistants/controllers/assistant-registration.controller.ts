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
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MinLength, Matches } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { ResponseMessage } from '@common/decorators';
import { AssistantRegistrationService } from '../services/assistant-registration.service';
import {
  RegistrationSessionGuard,
  RequireRegistrationStep,
} from '../../auth/guards/registration-session.guard';
import type { RegistrationRequest } from '../../auth/guards/registration-session.guard';
import { RegistrationStep } from '../../auth/schemas/registration-session.schema';

class VerifyInviteDto {
  @ApiProperty({ description: 'Invite token from the email link' })
  @IsString()
  @IsNotEmpty()
  token: string;
}

class CompleteAssistantRegistrationDto {
  @ApiProperty({
    description: 'Account password (min 8 chars, 1 uppercase, 1 lowercase, 1 number, 1 special character)',
    example: 'MyS3cureP@ss',
  })
  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters' })
  @Matches(
    /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,}$/,
    {
      message:
        'Password must contain at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special character',
    },
  )
  password: string;
}

/**
 * Assistant account creation flow.
 *
 * ┌──────┬────────────────────────────────────────────┬────────────────────────────────────────────┐
 * │ Step │ Endpoint                                   │ What happens                               │
 * ├──────┼────────────────────────────────────────────┼────────────────────────────────────────────┤
 * │  1   │ POST auth/register/assistant/verify-invite │ Validate invite token → receive sessionToken│
 * │  2   │ POST auth/register/identity                │ Submit BVN/NIN → SafeHaven OTP             │
 * │  3   │ POST auth/register/identity/verify         │ Validate phone OTP                         │
 * │  4   │ GET  auth/register/identity/preview        │ Review confirmed identity data             │
 * │  5   │ POST auth/register/assistant/complete      │ Set password → assistant account created   │
 * └──────┴────────────────────────────────────────────┴────────────────────────────────────────────┘
 *
 * Steps 2–4 reuse the existing user registration endpoints.
 * Steps 1 and 5 are assistant-specific.
 */
@ApiTags('Assistant Registration')
@Controller('auth/register/assistant')
export class AssistantRegistrationController {
  constructor(
    private readonly assistantRegistrationService: AssistantRegistrationService,
  ) {}

  @Post('verify-invite')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Step 1 — Verify invite token',
    description:
      'Submit the invite token from the invitation email link. ' +
      'Returns a sessionToken to be used as Bearer in steps 2–5.',
  })
  @ResponseMessage('Invite verified — you can now proceed with identity verification')
  async verifyInvite(@Body() dto: VerifyInviteDto) {
    return this.assistantRegistrationService.verifyInvite(dto.token);
  }

  @Post('complete')
  @UseGuards(RegistrationSessionGuard)
  @RequireRegistrationStep(RegistrationStep.IDENTITY_VERIFIED)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Step 5 — Complete assistant registration',
    description:
      'Set a password to finalise account creation. ' +
      'Returns an access token and basic assistant profile on success.',
  })
  @ResponseMessage('Account created successfully. Welcome to BridgePay!')
  async completeRegistration(
    @Req() req: RegistrationRequest,
    @Body() dto: CompleteAssistantRegistrationDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const ipAddress = req.ip ?? req.socket?.remoteAddress;
    const userAgent = req.headers['user-agent'] ?? 'unknown';

    const { refreshToken, ...rest } =
      await this.assistantRegistrationService.completeAssistantRegistration(
        req.registrationSession,
        dto.password,
        ipAddress,
        userAgent,
      );

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth/assistant',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });

    return rest;
  }
}
