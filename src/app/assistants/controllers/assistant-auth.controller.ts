import {
  Body,
  Controller,
  Delete,
  Post,
  HttpCode,
  HttpStatus,
  Request as NestRequest,
  Res,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiOperation, ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AssistantAuthService } from '../services/assistant-auth.service';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
  LoginRequestOtpDto,
  LoginVerifyDto,
} from '../../auth/dtos/auth.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  CreatePinDto,
} from '../../users/dtos/security.dto';
import {
  VerifyTotpSetupDto,
  DisableTotpDto,
  RegenerateBackupCodesDto,
} from '../../auth/dtos/totp.dto';

interface AuthenticatedRequest extends Request {
  user: { id: string; email: string; roles: string[] };
}

@ApiTags('Assistant Login')
@Controller('auth/assistant')
export class AssistantAuthController {
  constructor(private readonly assistantAuthService: AssistantAuthService) {}

  @Post('login/check')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant Login Step 1 — Check Identity',
    description: 'Check if an assistant account exists for the given email.',
  })
  @ResponseMessage('Email Checked for Login')
  async check(@Body() dto: LoginCheckDto) {
    return this.assistantAuthService.checkIdentity(dto.identity);
  }

  @Post('login/authenticate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant Login Step 2 — Authenticate',
    description: 'Verify password. Returns whether a PIN is set (determines 2FA method).',
  })
  @ResponseMessage('Account authenticated')
  async authenticate(@Body() dto: LoginAuthenticateDto) {
    return this.assistantAuthService.authenticate(dto.identity, dto.password);
  }

  @Post('login/request-otp')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant Login — Request Email OTP',
    description: 'Sends a 6-digit OTP to the assistant email for 2FA (used when no PIN is set).',
  })
  @ResponseMessage('OTP sent to your email')
  async requestOtp(@Body() dto: LoginRequestOtpDto) {
    await this.assistantAuthService.requestLoginOtp(dto.identity, dto.password);
    return null;
  }

  @Post('login/verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant Login Step 3 — Verify 2FA',
    description:
      'Submit 4-digit PIN or 6-digit OTP to complete login and receive a JWT + refresh token.',
  })
  @ResponseMessage('Login successful')
  async verifyLogin(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: LoginVerifyDto,
  ) {
    const ipAddress = getUserIpAddress(req);
    const userAgent = req.headers['user-agent'];

    const { refreshToken, ...result } = await this.assistantAuthService.verifyLogin(
      dto.identity,
      dto.password,
      dto.method,
      dto.code,
      ipAddress,
      userAgent,
    );

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth/assistant',
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    return result;
  }

  @Post('password/forgot')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assistant — Initiate password reset' })
  @ResponseMessage('If an account exists, a reset code has been sent to your email')
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.assistantAuthService.initiatePasswordReset(dto.email);
    return null;
  }

  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assistant — Reset password with OTP' })
  @ResponseMessage('Password reset successfully')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.assistantAuthService.resetPassword(dto.email, dto.otp, dto.password);
    return null;
  }

  @Post('token/refresh')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate Assistant Refresh Token',
    description: 'Rotate the HttpOnly refresh_token cookie and return a new access token.',
  })
  @ResponseMessage('Token refreshed successfully')
  async refresh(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];

    if (typeof refreshToken !== 'string') {
      throw new UnauthorizedException('Refresh token is required');
    }

    try {
      const { accessToken, newRefreshToken } =
        await this.assistantAuthService.refreshToken(refreshToken);

      res.cookie('refresh_token', newRefreshToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/auth/assistant',
        maxAge: 30 * 24 * 60 * 60 * 1000,
      });

      return { accessToken };
    } catch (error) {
      res.clearCookie('refresh_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/auth/assistant',
      });
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Could not refresh token');
    }
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant Logout',
    description: 'Revoke the assistant refresh token and clear the browser cookie.',
  })
  @ResponseMessage('Logout successful')
  async logout(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];
    if (typeof refreshToken === 'string') {
      await this.assistantAuthService.logout(refreshToken);
    }

    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth/assistant',
    });

    return null;
  }

  @Post('pin')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assistant — Set transaction PIN (first-time setup)' })
  @ResponseMessage('Transaction PIN created successfully')
  async createPin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: CreatePinDto,
  ) {
    await this.assistantAuthService.createPin(req.user.id, dto.pin);
    return null;
  }

  // ─── TOTP / Authenticator App ─────────────────────────────────────────────

  @Post('totp/setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant — Initiate authenticator app setup',
    description: 'Returns a QR code data URL and manual key. Scan with any TOTP app, then call verify-setup.',
  })
  @ResponseMessage('Authenticator app setup initiated')
  async setupTotp(@NestRequest() req: AuthenticatedRequest) {
    return this.assistantAuthService.setupTotp(req.user.id);
  }

  @Post('totp/verify-setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant — Verify first TOTP code to activate authenticator app',
    description: 'Confirms setup and returns 10 one-time backup codes (shown once — save them).',
  })
  @ResponseMessage('Authenticator app enabled')
  async verifyTotpSetup(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: VerifyTotpSetupDto,
  ) {
    return this.assistantAuthService.verifyTotpSetup(req.user.id, dto.token);
  }

  @Delete('totp/disable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant — Disable authenticator app',
    description: 'Requires current password. Clears TOTP secret and all backup codes.',
  })
  @ResponseMessage('Authenticator app disabled')
  async disableTotp(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: DisableTotpDto,
  ) {
    await this.assistantAuthService.disableTotp(req.user.id, dto.password);
    return null;
  }

  @Post('totp/backup-codes/regenerate')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Assistant — Regenerate backup codes',
    description: 'Requires a valid TOTP token. Invalidates existing codes and returns 10 new ones.',
  })
  @ResponseMessage('Backup codes regenerated')
  async regenerateBackupCodes(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: RegenerateBackupCodesDto,
  ) {
    return this.assistantAuthService.regenerateBackupCodes(req.user.id, dto.token);
  }
}
