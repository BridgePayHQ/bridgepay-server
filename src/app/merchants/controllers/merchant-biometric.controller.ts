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
import { CurrentUser, Public, ResponseMessage } from '@common/decorators';
import { getUserIpAddress } from '@common/utils/request.util';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantAuthService } from '../services/merchant-auth.service';
import {
  BiometricLoginDto,
  DisableBiometricDto,
  EnableBiometricDto,
} from '../dtos/merchant-auth.dto';
import { MERCHANT_REFRESH_COOKIE } from './merchant-auth.controller';

/**
 * Fingerprint / Face ID sign-in. The phone holds a secret the server
 * issued (only its hash is stored here) behind the OS biometric check;
 * an access token is never kept on the phone for this.
 */
@ApiTags('Merchant Auth')
@Controller('merchant/auth/biometric')
export class MerchantBiometricController {
  constructor(private readonly authService: MerchantAuthService) {}

  @Post('enable')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Merchant — Turn on fingerprint / Face ID sign-in for this phone',
    description:
      'Returns { credential_id, secret } once; keep the secret behind the phone’s biometric check.',
  })
  @ResponseMessage('Biometric sign-in turned on')
  async enable(
    @CurrentUser('id') staffId: string,
    @Body() dto: EnableBiometricDto,
  ) {
    return this.authService.enableDeviceCredential(staffId, dto.device_name);
  }

  @Post('login')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({
    summary: 'Merchant — Sign in with fingerprint / Face ID',
    description:
      'Exchanges the device credential for a session, as login does. The secret is replaced: store the returned biometric.secret.',
  })
  @ResponseMessage('Signed in')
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
    res.cookie('refresh_token', refreshToken, MERCHANT_REFRESH_COOKIE);
    return result;
  }

  @Post('disable')
  @Public()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Merchant — Turn off biometric sign-in on a phone' })
  @ResponseMessage('Biometric sign-in turned off')
  async disable(@Body() dto: DisableBiometricDto): Promise<null> {
    await this.authService.disableDeviceCredential(dto.credential_id, dto.secret);
    return null;
  }
}
