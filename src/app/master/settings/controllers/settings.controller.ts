import { Controller, Get, Patch, Param, Body, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { SettingsService } from '../services/settings.service';
import { UpdateSettingDto } from '../dtos/update-setting.dto';
import { UpdatePaymentRequestFeesDto } from '../dtos/update-payment-request-fees.dto';
import { UpdateAssistantCommissionDto } from '../dtos/update-assistant-commission.dto';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@common/guards/roles.guard';
import { Roles, ResponseMessage } from '@common/decorators';
import { UserRole } from '@common/enums/roles.enum';

@ApiTags('Settings')
@Controller('settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Get all global settings' })
  @ResponseMessage('Settings retrieved successfully')
  async getAllSettings() {
    return this.settingsService.getAllSettings();
  }

  @Get('rates/open-market')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Fetch live open market rates' })
  @ResponseMessage('Open market rates fetched successfully')
  async getOpenMarketRates() {
    return this.settingsService.fetchOpenMarketRates();
  }

  @Get('rates/manual')
  @ApiOperation({ summary: 'Get manual rates' })
  @ResponseMessage('Manual rates retrieved successfully')
  async getManualRates() {
    return this.settingsService.getManualRates();
  }

  @Patch('rates/manual')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Update manual rates' })
  @ResponseMessage('Manual rates updated successfully')
  async updateManualRates(
    @Body() updateSettingDto: UpdateSettingDto,
  ) {
    return this.settingsService.updateManualRates(updateSettingDto.value);
  }

  @Get('payment-request-fees')
  @ApiOperation({ summary: 'Get payment request fee tiers' })
  @ResponseMessage('Payment request fees retrieved successfully')
  async getPaymentRequestFees() {
    return this.settingsService.getPaymentRequestFees();
  }

  @Patch('payment-request-fees')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Update payment request fee tiers' })
  @ResponseMessage('Payment request fees updated successfully')
  async updatePaymentRequestFees(
    @Body() dto: UpdatePaymentRequestFeesDto,
  ) {
    void dto;
    return this.settingsService.updatePaymentRequestFees();
  }

  @Get('assistant-commission')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
    UserRole.PAYMENT_ASSISTANT,
  )
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Get assistant commission rate' })
  @ResponseMessage('Assistant commission rate retrieved successfully')
  async getAssistantCommissionRate() {
    return { rate: await this.settingsService.getAssistantCommissionRate() };
  }

  @Patch('assistant-commission')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Update assistant commission rate (0–1 decimal)' })
  @ResponseMessage('Assistant commission rate updated successfully')
  async updateAssistantCommissionRate(@Body() dto: UpdateAssistantCommissionDto) {
    void dto;
    return this.settingsService.updateAssistantCommissionRate();
  }

  @Get(':key')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.ADMIN,
    UserRole.SUPER_ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Get a specific setting by key' })
  @ResponseMessage('Setting retrieved successfully')
  async getSettingByKey(@Param('key') key: string) {
    return this.settingsService.getSettingByKey(key);
  }

  @Patch(':key')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPER_ADMIN)
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Update a specific setting' })
  @ResponseMessage('Setting updated successfully')
  async updateSetting(
    @Param('key') key: string,
    @Body() updateSettingDto: UpdateSettingDto,
  ) {
    return this.settingsService.updateSetting(key, updateSettingDto.value);
  }
}
