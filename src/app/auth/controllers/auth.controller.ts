import {
  Body,
  Controller,
  Post,
  HttpCode,
  HttpStatus,
  Patch,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ResponseMessage, HateoasLinks } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { AuthService } from '../services/auth.service';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
  LoginOtpVerifyDto,
} from '../dtos/auth.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  ChangePasswordDto,
} from '../../users/dtos/security.dto';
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
  constructor(private readonly authService: AuthService) {}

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
    description:
      'Verify password and trigger an OTP send to the registered email.',
  })
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/auth/login/otp-verify`,
      method: 'POST',
      title: 'Verify OTP',
    },
  }))
  @ResponseMessage(
    'Account authenticated — Verification code sent to your email',
  )
  async authenticate(@NestRequest() req: Request, @Body() dto: LoginAuthenticateDto) {
    const ipAddress = getUserIpAddress(req);
    await this.authService.authenticate(dto.identity, dto.password, ipAddress);
    return null;
  }

  @Post('login/otp-verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 3 — Verify OTP',
    description: 'Submit the 6-digit OTP to complete login and receive a JWT.',
  })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Login successful')
  async otpVerify(@NestRequest() req: Request, @Body() dto: LoginOtpVerifyDto) {
    const ipAddress = getUserIpAddress(req);
    const userAgent = req.headers['user-agent'];
    return await this.authService.verifyOtp(dto.identity, dto.otp, ipAddress, userAgent);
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
}
