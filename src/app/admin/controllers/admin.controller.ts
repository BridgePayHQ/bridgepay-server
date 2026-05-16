import {
  Controller,
  Post,
  Body,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AdminService } from '../services/admin.service';
import { ColdInviteAdminDto, InviteAdminDto } from '../dtos/admin.dto';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
  LoginOtpVerifyDto,
} from '@app/auth/dtos/auth.dto';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { Roles, ResponseMessage } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';

@ApiTags('Admin')
@Controller('admin')
export class AdminController {
  constructor(private readonly adminService: AdminService) {}

  @Post('invite/cold')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Cold invite an admin',
    description: 'Bypass internal auth using a secret key to seed the first admins.',
  })
  @ResponseMessage('Admin invited successfully')
  async coldInvite(@Body() dto: ColdInviteAdminDto) {
    return this.adminService.coldInviteAdmin(dto);
  }

  @Post('invite')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Invite an admin',
    description: 'Create a new admin account via an existing administrative session.',
  })
  @ResponseMessage('Admin invited successfully')
  async invite(@Body() dto: InviteAdminDto) {
    return this.adminService.inviteAdmin(dto);
  }

  @Post('auth/login/check')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Login Step 1 — Identity Check',
    description: 'Verify if an administrative account exists for the given identity.',
  })
  @ResponseMessage('Admin identity verified')
  async check(@Body() dto: LoginCheckDto) {
    return this.adminService.checkAdminIdentity(dto.identity);
  }

  @Post('auth/login/authenticate')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Login Step 2 — Password Authentication',
    description: 'Validate password and trigger administrative OTP.',
  })
  @ResponseMessage('Admin authenticated — Verification code sent')
  async authenticate(@Body() dto: LoginAuthenticateDto) {
    await this.adminService.authenticateAdmin(dto.identity, dto.password);
    return null;
  }

  @Post('auth/login/otp-verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Login Step 3 — Final Verification',
    description: 'Submit administrative OTP to receive session token.',
  })
  @ResponseMessage('Admin Login successful')
  async otpVerify(@Body() dto: LoginOtpVerifyDto) {
    return this.adminService.verifyAdminOtp(dto.identity, dto.otp);
  }
}
