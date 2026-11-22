import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { AuthService } from '../services/auth.service';
import {
  BiometricLoginDto,
  DisableBiometricDto,
  EnableBiometricDto,
} from '../dtos/auth.dto';

/**
 * Fingerprint / Face ID sign-in for the user app. The phone holds a secret
 * the server issued (only its hash is stored) behind the OS biometric
 * check; no password or access token is kept on the phone for this.
 */
@ApiTags('Login')
@Controller('auth/biometric')
export class BiometricAuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('enable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Turn on fingerprint / Face ID sign-in for this phone',
    description:
      'Returns { credential_id, secret } once; keep the secret behind the phone’s biometric check.',
  })
  @ResponseMessage('Biometric sign-in turned on')
  async enable(
    @CurrentUser('id') userId: string,
    @Body() dto: EnableBiometricDto,
  ) {
    return this.authService.enableDeviceCredential(userId, dto.device_name);
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Sign in with fingerprint / Face ID',
    description:
      'Exchanges the device credential for a session, as login/verify does. The secret is replaced: store the returned biometric.secret.',
  })
  @ResponseMessage('Login successful')
  async login(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: BiometricLoginDto,
  ) {
    const { refreshToken, ...result } =
      await this.authService.signInWithDeviceCredential(
        dto.credential_id,
        dto.secret,
        getUserIpAddress(req),
        req.headers['user-agent'],
      );
    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/auth',
      maxAge: 30 * 24 * 60 * 60 * 1000,
    });
    return result;
  }

  @Post('disable')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Turn off biometric sign-in on a phone' })
  @ResponseMessage('Biometric sign-in turned off')
  async disable(@Body() dto: DisableBiometricDto): Promise<null> {
    await this.authService.disableDeviceCredential(dto.credential_id, dto.secret);
    return null;
  }
}
