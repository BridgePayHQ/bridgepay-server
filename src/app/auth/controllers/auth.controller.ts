import { Body, Controller, Post, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ResponseMessage } from '@common/decorators';
import { AuthService } from '../services/auth.service';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
  LoginOtpVerifyDto,
} from '../dtos/auth.dto';

@ApiTags('Login')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('login/check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 1 — Check Identity',
    description: 'Check if an email or mobile number exists in the database.',
  })
  @ResponseMessage('Email Checked for Login')
  async check(@Body() dto: LoginCheckDto) {
    return this.authService.checkIdentity(dto.identity);
  }

  @Post('login/authenticate')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 2 — Authenticate',
    description: 'Verify password and trigger an OTP send to the registered email.',
  })
  @ResponseMessage('Account authenticated — Verification code sent to your email')
  async authenticate(@Body() dto: LoginAuthenticateDto) {
    await this.authService.authenticate(dto.identity, dto.password);
    return null;
  }

  @Post('login/otp-verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Login Step 3 — Verify OTP',
    description: 'Submit the 6-digit OTP to complete login and receive a JWT.',
  })
  @ResponseMessage('Login successful')
  async otpVerify(@Body() dto: LoginOtpVerifyDto) {
    return this.authService.verifyOtp(dto.identity, dto.otp);
  }
}
