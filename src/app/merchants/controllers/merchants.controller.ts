import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Put,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage } from '@common/decorators';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { MerchantsService } from '../services/merchants.service';
import {
  SetMerchantPasscodeDto,
  SetPushNotificationsDto,
} from '../dtos/merchant-auth.dto';

/** Home and Settings for the signed-in staff member's organisation. */
@ApiTags('Merchant')
@Controller('merchant')
@UseGuards(JwtAuthGuard)
@ApiBearerAuth()
export class MerchantsController {
  constructor(private readonly merchantsService: MerchantsService) {}

  @Get('dashboard')
  @ApiOperation({
    summary: 'Home: organisation, balance, budget insight and recent activity',
  })
  @ResponseMessage('Dashboard retrieved')
  async getDashboard(@CurrentUser('id') staffId: string) {
    return this.merchantsService.getDashboard(staffId);
  }

  @Get('settings')
  @ApiOperation({
    summary:
      'Settings: organisation, staff, settlement account and preferences',
  })
  @ResponseMessage('Settings retrieved')
  async getSettings(@CurrentUser('id') staffId: string) {
    return this.merchantsService.getSettings(staffId);
  }

  @Put('passcode')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Set or change the transaction passcode',
    description:
      '4 digits; `current_pin` is required when one is already set. Confirms withdrawals (MER-23).',
  })
  @ResponseMessage('Passcode saved')
  async setPasscode(
    @CurrentUser('id') staffId: string,
    @Body() dto: SetMerchantPasscodeDto,
  ): Promise<null> {
    await this.merchantsService.setPasscode(
      staffId,
      dto.new_pin,
      dto.current_pin,
    );
    return null;
  }

  @Patch('settings/notifications')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Turn push notifications on or off for the organisation',
  })
  @ResponseMessage('Preference saved')
  async setPushNotifications(
    @CurrentUser('id') staffId: string,
    @Body() dto: SetPushNotificationsDto,
  ): Promise<null> {
    await this.merchantsService.setPushNotifications(staffId, dto.enabled);
    return null;
  }
}
