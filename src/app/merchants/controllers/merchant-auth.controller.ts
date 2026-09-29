import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public, ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { MerchantAuthService } from '../services/merchant-auth.service';
import {
  MerchantForgotPasswordDto,
  MerchantLoginDto,
  MerchantResetPasswordDto,
} from '../dtos/merchant-auth.dto';

/** The refresh cookie is scoped to the merchant auth routes only. */
export const MERCHANT_REFRESH_COOKIE: CookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax',
  path: '/api/v1/merchant/auth',
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
};

/** Sign-in and recovery: reachable without a bearer token by design. */
@ApiTags('Merchant Auth')
@Controller('merchant/auth')
@Public()
export class MerchantAuthController {
  constructor(private readonly authService: MerchantAuthService) {}

  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merchant — Sign in',
    description:
      'Email + password. Sets the HttpOnly `refresh_token` cookie and returns an access token.',
  })
  @ResponseMessage('Signed in')
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: MerchantLoginDto,
  ) {
    const { refreshToken, ...result } = await this.authService.login(
      dto.email,
      dto.password,
      getUserIpAddress(req),
      req.headers['user-agent'],
    );
    res.cookie('refresh_token', refreshToken, MERCHANT_REFRESH_COOKIE);
    return result;
  }

  @Post('forgot-password')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merchant — Request a password reset link',
    description:
      'Always succeeds so the response cannot confirm which emails exist.',
  })
  @ResponseMessage(
    'If an account exists for that email, reset instructions have been sent.',
  )
  async forgotPassword(@Body() dto: MerchantForgotPasswordDto): Promise<null> {
    await this.authService.initiatePasswordReset(dto.email);
    return null;
  }

  @Post('reset-password')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merchant — Set a new password with the emailed token',
  })
  @ResponseMessage('Password updated')
  async resetPassword(@Body() dto: MerchantResetPasswordDto): Promise<null> {
    await this.authService.resetPassword(dto.token, dto.password);
    return null;
  }

  @Post('token/refresh')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Merchant — Rotate refresh token',
    description:
      'Rotates the HttpOnly `refresh_token` cookie and returns a new access token.',
  })
  @ResponseMessage('Token refreshed successfully')
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];
    if (typeof refreshToken !== 'string') {
      throw new UnauthorizedException('Refresh token is required');
    }

    try {
      const { accessToken, newRefreshToken } =
        await this.authService.refreshToken(refreshToken);
      res.cookie('refresh_token', newRefreshToken, MERCHANT_REFRESH_COOKIE);
      return { accessToken };
    } catch (error) {
      res.clearCookie('refresh_token', MERCHANT_REFRESH_COOKIE);
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Could not refresh token');
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Merchant — Sign out (revokes the refresh token)' })
  @ResponseMessage('Signed out')
  async logout(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<null> {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];
    if (typeof refreshToken === 'string') {
      await this.authService.logout(refreshToken);
    }
    res.clearCookie('refresh_token', MERCHANT_REFRESH_COOKIE);
    return null;
  }
}
