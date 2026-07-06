import {
  Body,
  Controller,
  Delete,
  Post,
  HttpCode,
  HttpStatus,
  Patch,
  UseGuards,
  Res,
  UnauthorizedException,
  Request as NestRequest,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { type Request, type Response } from 'express';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { UserStatus } from '@common/enums/status.enum';
import { RefreshTokenService } from '../services/refresh-token.service';
import { JwtService } from '@nestjs/jwt';
import { ResponseMessage, HateoasLinks } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { AuthService } from '../services/auth.service';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
} from '../dtos/auth.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  ChangePasswordDto,
} from '../../users/dtos/security.dto';
import {
  VerifyTotpSetupDto,
  DisableTotpDto,
  RegenerateBackupCodesDto,
} from '../dtos/totp.dto';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
    roles: string[];
  };
}

@ApiTags('Login')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly jwtService: JwtService,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  @Post('login/check')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 1 — Check Identity',
    description: 'Check if an email or mobile number exists in the database.',
  })
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/login/authenticate`,
      method: 'POST',
      title: 'Authenticate (Password)',
    },
  }))
  @ResponseMessage('Email Checked for Login')
  async check(@Body() dto: LoginCheckDto) {
    return this.authService.checkIdentity(dto.identity);
  }

  @Post('login/authenticate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 2 — Authenticate',
    description: 'Verify password and proceed to 2FA.',
  })
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/login/verify`,
      method: 'POST',
      title: 'Verify 2FA',
    },
  }))
  @ResponseMessage('Account authenticated')
  async authenticate(
    @NestRequest() req: Request,
    @Body() dto: LoginAuthenticateDto,
  ) {
    return await this.authService.authenticate(dto.identity, dto.password);
  }

  @Post('login/request-otp')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Request Email OTP for Login',
    description: 'Sends a 6-digit OTP to the user email for 2FA fallback.',
  })
  @ResponseMessage('OTP sent to your email')
  async requestOtp(@Body() dto: import('../dtos/auth.dto').LoginRequestOtpDto) {
    await this.authService.requestLoginOtp(dto.identity, dto.password);
    return null;
  }

  @Post('login/verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 3 — Verify 2FA',
    description: 'Submit the 4-digit PIN or 6-digit OTP to complete login and receive a JWT.',
  })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Login successful')
  async verifyLogin(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: import('../dtos/auth.dto').LoginVerifyDto,
  ) {
    const ipAddress = getUserIpAddress(req);
    const userAgent = req.headers['user-agent'];

    const { refreshToken, ...result } = await this.authService.verifyLogin(
      dto.identity,
      dto.password,
      dto.method,
      dto.code,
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

    return result;
  }

  @Post('password/forgot')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate password reset' })
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/password/reset`,
      method: 'POST',
      title: 'Complete Password Reset',
    },
  }))
  @ResponseMessage('If your email is registered, you will receive an OTP')
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.authService.initiatePasswordReset(dto.email);
    return null;
  }

  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset password with OTP' })
  @HateoasLinks((_, req) => ({
    retry: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/password/forgot`,
      method: 'POST',
      title: 'Resend OTP',
    },
    login: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/login/check`,
      method: 'POST',
      title: 'Login',
    },
  }))
  @ResponseMessage('Password has been reset successfully')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.authService.resetPassword(dto.email, dto.otp, dto.password);
    return null;
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard)
  @Patch('password/change')
  @ApiOperation({ summary: 'Change password (authenticated)' })
  @HateoasLinks((_, req) => ({
    profile: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Password changed successfully')
  async changePassword(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: ChangePasswordDto,
  ) {
    await this.authService.changePassword(
      req.user.id,
      dto.old_password,
      dto.new_password,
    );
    return null;
  }

  @Post('token/refresh')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate Refresh Token',
    description:
      'Rotate the refresh token delivered via HttpOnly cookie and return a new access token.',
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
      const { newRawToken, userId, sessionId } =
        await this.refreshTokenService.rotateRefreshToken(refreshToken);

      const user = await this.userModel.findById(userId);
      if (!user) {
        throw new UnauthorizedException('User not found');
      }
      if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
        throw new UnauthorizedException(
          'Your account has been deactivated. Please contact support for assistance.',
        );
      }
      if (user.status === UserStatus.SUSPENDED) {
        throw new UnauthorizedException(
          'Your account has been suspended. Please contact support for assistance.',
        );
      }
      if (user.status === UserStatus.INACTIVE) {
        throw new UnauthorizedException(
          'Your account is inactive. Please contact support for assistance.',
        );
      }

      const accessToken = this.jwtService.sign({
        sub: user._id.toString(),
        email: user.email,
        roles: user.roles,
        sid: sessionId,
      });

      res.cookie('refresh_token', newRawToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/auth',
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      return { accessToken };
    } catch (error) {
      res.clearCookie('refresh_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/auth',
      });
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Could not refresh token');
    }
  }

  // ─── TOTP / Authenticator App ─────────────────────────────────────────────

  @Post('totp/setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Initiate authenticator app setup',
    description: 'Returns a QR code data URL and manual key. Scan with any TOTP app, then call verify-setup.',
  })
  @ResponseMessage('Authenticator app setup initiated')
  async setupTotp(@NestRequest() req: AuthenticatedRequest) {
    return this.authService.setupTotp(req.user.id);
  }

  @Post('totp/verify-setup')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify first TOTP code to activate authenticator app',
    description: 'Confirms setup and returns 10 one-time backup codes (shown once — save them).',
  })
  @ResponseMessage('Authenticator app enabled')
  async verifyTotpSetup(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: VerifyTotpSetupDto,
  ) {
    return this.authService.verifyTotpSetup(req.user.id, dto.token);
  }

  @Delete('totp/disable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Disable authenticator app',
    description: 'Requires current password. Clears TOTP secret and all backup codes.',
  })
  @ResponseMessage('Authenticator app disabled')
  async disableTotp(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: DisableTotpDto,
  ) {
    await this.authService.disableTotp(req.user.id, dto.password);
    return null;
  }

  @Post('totp/backup-codes/regenerate')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Regenerate backup codes',
    description: 'Requires a valid TOTP token. Invalidates existing codes and returns 10 new ones.',
  })
  @ResponseMessage('Backup codes regenerated')
  async regenerateBackupCodes(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: RegenerateBackupCodesDto,
  ) {
    return this.authService.regenerateBackupCodes(req.user.id, dto.token);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Logout',
    description: 'Revoke the refresh token and clear the browser cookie.',
  })
  @ResponseMessage('Logout successful')
  async logout(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];
    if (typeof refreshToken === 'string') {
      await this.refreshTokenService.revokeRefreshToken(refreshToken);
    }

    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth',
    });

    return null;
  }
}
