import {
  Controller,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import { ResponseMessage, Roles } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';
import { ReferralService } from '../services/referral.service';

/**
 * Referral codes for accounts that have none: people who signed up before
 * the referral engine, and businesses from before business referrals. A
 * code that already exists is never changed.
 */
@ApiTags('Admin Referrals')
@Controller('admin/referral-codes')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@ApiBearerAuth()
export class AdminReferralCodesController {
  constructor(private readonly referrals: ReferralService) {}

  @Post('users/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Give a person a referral code if they have none' })
  @ResponseMessage('Referral code ready')
  async forUser(@Param('id') id: string) {
    const referral_code = await this.referrals.ensureUserCode(id);
    if (!referral_code) throw new NotFoundException('User not found');
    return { referral_code };
  }

  @Post('merchants/:id')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Give a business a referral code if it has none' })
  @ResponseMessage('Referral code ready')
  async forMerchant(@Param('id') id: string) {
    const referral_code = await this.referrals.ensureMerchantCode(id);
    if (!referral_code) throw new NotFoundException('Organisation not found');
    return { referral_code };
  }

  @Post('missing')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'One click: a code for every person and business that has none',
  })
  @ResponseMessage('Referral codes generated')
  generateMissing() {
    return this.referrals.generateMissingCodes();
  }
}
