import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Patch,
  Post,
  Query,
  Param,
  UseGuards,
  Request as NestRequest,
} from '@nestjs/common';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { Request } from 'express';
import { Throttle } from '@nestjs/throttler';
import { ResponseMessage, HateoasLinks } from '@common/decorators';
import { UsersService } from '../services/users.service';

import { SetUsernameDto, UpdateProfileDto, UpdateProfilePictureDto } from '../dtos/users.dto';
import { UpdateNotificationPreferencesDto } from '../dtos/update-notification-preferences.dto';
import { SaveFcmTokenDto } from '../dtos/save-fcm-token.dto';
import { UpdateAddressDto } from '../dtos/address.dto';
import { TransactionFiltersDto } from '../dtos/transactions-filter.dto';
import { CreatePinDto, ChangePinDto, ResetPinDto, VerifyPinDto } from '../dtos/security.dto';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';

interface AuthenticatedRequest extends Request {
  user: {
    id: string;
    email: string;
    roles: string[];
  };
}

@ApiTags('Users')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('profile')
  @ApiOperation({ summary: 'Get full user profile data' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
    'recent-transactions': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/recent-transactions`,
      method: 'GET',
      title: 'Recent Transactions',
    },
  }))
  async getProfile(@NestRequest() req: AuthenticatedRequest) {
    const userId = req.user.id;
    return this.usersService.getProfile(userId);
  }

  @Get('dashboard')
  @ApiOperation({ summary: 'Get user dashboard data' })
  @HateoasLinks((_, req) => ({
    'recent-transactions': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/recent-transactions`,
      method: 'GET',
      title: 'Recent Transactions',
    },
  }))
  async getDashboard(@NestRequest() req: AuthenticatedRequest) {
    const userId = req.user.id;
    return this.usersService.getDashboardData(userId);
  }

  @Get('recent-transactions')
  @ApiOperation({ summary: 'Get user 10 most recent transactions' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
    'all-transactions': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/transactions`,
      method: 'GET',
      title: 'Full Transaction History',
    },
  }))
  async getRecentTransactions(@NestRequest() req: AuthenticatedRequest) {
    const userId = req.user.id;
    return this.usersService.getRecentTransactions(userId);
  }

  @Get('transactions')
  @ApiOperation({ summary: 'Get filtered and paginated transactions' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
    'recent-transactions': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/recent-transactions`,
      method: 'GET',
      title: 'Recent Transactions',
    },
  }))
  async getTransactions(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: TransactionFiltersDto,
  ) {
    const userId = req.user.id;
    return this.usersService.getFilteredTransactions(userId, query);
  }

  @Get('transactions/metrics')
  @ApiOperation({ summary: 'Get transaction metrics (inflow/outflow)' })
  async getTransactionMetrics(
    @NestRequest() req: AuthenticatedRequest,
    @Query() query: TransactionFiltersDto,
  ) {
    const userId = req.user.id;
    return this.usersService.getTransactionsMetrics(userId, query);
  }

  @Get('transactions/:id')
  @ApiOperation({ summary: 'Get a single transaction by ID' })
  @ResponseMessage('Transaction retrieved successfully')
  async getTransaction(
    @NestRequest() req: AuthenticatedRequest,
    @Param('id') id: string,
  ) {
    const userId = req.user.id;
    return this.usersService.getTransactionById(userId, id);
  }

  @Patch('username')
  @ApiOperation({ summary: 'Set or update user username' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Username updated successfully')
  async setUsername(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: SetUsernameDto,
  ) {
    const userId = req.user.id;
    return await this.usersService.setUsername(userId, dto.username);
  }

  @Patch('profile')
  @ApiOperation({ summary: 'Update editable profile fields (employment status)' })
  @HateoasLinks((_, req) => ({
    profile: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/profile`,
      method: 'GET',
      title: 'Get Profile',
    },
  }))
  @ResponseMessage('Profile updated successfully')
  async updateProfile(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: UpdateProfileDto,
  ) {
    return await this.usersService.updateProfile(req.user.id, dto);
  }

  @Patch('profile-picture')
  @ApiOperation({ summary: 'Update profile picture' })
  @HateoasLinks((_, req) => ({
    profile: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/profile`,
      method: 'GET',
      title: 'Get Profile',
    },
  }))
  @ResponseMessage('Profile picture updated successfully')
  async updateProfilePicture(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: UpdateProfilePictureDto,
  ) {
    return await this.usersService.updateProfilePicture(req.user.id, dto.profilePicture);
  }

  @Patch('address')
  @ApiOperation({ summary: 'Update user address' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Address updated successfully')
  async setAddress(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: UpdateAddressDto,
  ) {
    const userId = req.user.id;
    return await this.usersService.updateAddress(userId, dto);
  }

  @Post('pin')
  @ApiOperation({ summary: 'Create transaction PIN' })
  @HateoasLinks((_, req) => ({
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Transaction PIN created successfully')
  async createPin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: CreatePinDto,
  ) {
    await this.usersService.createPin(req.user.id, dto.pin);
    return null;
  }

  @Post('pin/verify')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Check the transaction PIN (e.g. before turning on biometric payments)' })
  @ResponseMessage('Transaction PIN verified')
  async verifyPin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: VerifyPinDto,
  ) {
    await this.usersService.verifyPin(req.user.id, dto.pin);
    return null;
  }

  @Patch('pin/change')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Change transaction PIN' })
  @HateoasLinks((_, req) => ({
    'forgot-pin': {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/pin/forgot`,
      method: 'POST',
      title: 'Reset Forgotten PIN',
    },
  }))
  @ResponseMessage('Transaction PIN updated successfully')
  async changePin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: ChangePinDto,
  ) {
    await this.usersService.changePin(req.user.id, dto.old_pin, dto.new_pin);
    return null;
  }

  @Post('pin/forgot')
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @ApiOperation({ summary: 'Initiate transaction PIN reset' })
  @HttpCode(HttpStatus.OK)
  @HateoasLinks((_, req) => ({
    next: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/pin/reset`,
      method: 'POST',
      title: 'Complete PIN Reset',
    },
  }))
  @ResponseMessage('A recovery OTP has been sent to your email for PIN reset')
  async forgotPin(@NestRequest() req: AuthenticatedRequest) {
    await this.usersService.initiatePinReset(req.user.id);
    return null;
  }

  @Patch('fcm-token')
  @ApiOperation({ summary: "Register this device's push token (multiple devices per user supported)" })
  @ResponseMessage('FCM token registered successfully')
  async saveFcmToken(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: SaveFcmTokenDto,
  ) {
    await this.usersService.addFcmToken(req.user.id, dto.fcmToken);
    return null;
  }

  @Delete('fcm-token')
  @ApiOperation({ summary: "Remove this device's push token (e.g. on logout) without affecting other devices" })
  @ResponseMessage('FCM token removed successfully')
  async removeFcmToken(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: SaveFcmTokenDto,
  ) {
    await this.usersService.removeFcmToken(req.user.id, dto.fcmToken);
    return null;
  }

  @Patch('notifications/preferences')
  @ApiOperation({ summary: 'Update notification preferences' })
  @HateoasLinks((_, req) => ({
    profile: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/profile`,
      method: 'GET',
      title: 'Get Profile',
    },
  }))
  @ResponseMessage('Notification preferences updated successfully')
  async updateNotificationPreferences(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: UpdateNotificationPreferencesDto,
  ) {
    return this.usersService.updateNotificationPreferences(req.user.id, dto);
  }

  @Post('pin/reset')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Reset transaction PIN with OTP' })
  @HttpCode(HttpStatus.OK)
  @HateoasLinks((_, req) => ({
    retry: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/pin/forgot`,
      method: 'POST',
      title: 'Resend PIN Recovery OTP',
    },
    dashboard: {
      href: `${req.protocol}://${req.get('host')}/api/v1/users/dashboard`,
      method: 'GET',
      title: 'User Dashboard',
    },
  }))
  @ResponseMessage('Transaction PIN has been reset successfully')
  async resetPin(
    @NestRequest() req: AuthenticatedRequest,
    @Body() dto: ResetPinDto,
  ) {
    await this.usersService.resetPin(req.user.id, dto.otp, dto.new_pin);
    return null;
  }

  @HttpCode(HttpStatus.OK)
  @Post('deactivate')
  @ApiOperation({
    summary: 'Delete user account',
    description:
      'Closes the account immediately (sessions revoked, login blocked) and schedules permanent ' +
      'anonymisation after the ACCOUNT_DELETION_GRACE_DAYS grace period. Support can restore the ' +
      'account until that date; afterwards deletion is irreversible.',
  })
  @ResponseMessage('Your account has been closed and is scheduled for permanent deletion')
  async deactivateAccount(@NestRequest() req: AuthenticatedRequest) {
    return this.usersService.deactivateAccount(req.user.id);
  }
}
