import {
  Controller,
  Get,
  NotFoundException,
  Post,
  Patch,
  Body,
  Query,
  Param,
  HttpCode,
  HttpStatus,
  UseGuards,
  Res,
  Request as NestRequest,
  UnauthorizedException,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { getUserIpAddress } from '@common/utils/request.util';
import { Throttle } from '@nestjs/throttler';
import { ApiTags, ApiOperation, ApiBearerAuth } from '@nestjs/swagger';
import { AdminService } from '../services/admin.service';
import { IdentityOwner, IdentityRevealService } from '../services/identity-reveal.service';
import { AdminReferralsService } from '../services/admin-referrals.service';
import { ColdInviteAdminDto, InviteAdminDto, DashboardAnalyticsQueryDto, AdminLoginVerifyDto, SetLoginCodeDto, UpdateLoginCodeDto, UpdateAdminProfileDto } from '../dtos/admin.dto';
import { GetUsersDto, GetUserByIdQueryDto, UserLocationsQueryDto, IdentityDuplicatesQueryDto } from '../dtos/get-users.dto';
import { IdentityDuplicatesService } from '@app/identity-duplicates/identity-duplicates.service';
import { GetAdminsDto } from '../dtos/get-admins.dto';
import { PlatformTransactionFiltersDto } from '../dtos/platform-transactions.dto';
import {
  LoginCheckDto,
  LoginAuthenticateDto,
} from '@app/auth/dtos/auth.dto';
import {
  ForgotPasswordDto,
  ResetPasswordDto,
  ChangePasswordDto,
} from '@app/users/dtos/security.dto';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { Roles, ResponseMessage, CurrentUser } from '@common/decorators';
import { STAFF_ROLES, UserRole } from '@common/enums/roles.enum';
import { bankLogoDirectory } from '@app/merchants/bank-logos';
import { canSeeRevenue, withoutBillRevenue } from '@common/utils/revenue-visibility';

@ApiTags('Admin')
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly identityReveal: IdentityRevealService,
    private readonly adminReferrals: AdminReferralsService,
    private readonly identityDuplicates: IdentityDuplicatesService,
  ) {}

  // ─── Bank logos ───────────────────────────────────────────────────────────

  @Get('banks/logos')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Bank logo index (code and normalised name → logo path)' })
  @ResponseMessage('Bank logos retrieved')
  getBankLogos() {
    return bankLogoDirectory();
  }

  // ─── Dashboard ────────────────────────────────────────────────────────────

  @Get('dashboard/summary')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Dashboard Summary Statistics' })
  @ResponseMessage('Dashboard summary retrieved')
  async getDashboardSummary(@CurrentUser() staff: { roles?: UserRole[] }) {
    const summary = await this.adminService.getDashboardSummary();
    if (canSeeRevenue(staff?.roles)) return summary;
    // Customer Support: activity, not BridgePay's revenue.
    return { ...summary, total_revenue: null, gross_revenue: null, commissions_paid: null };
  }

  @Get('dashboard/analytics')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
    UserRole.MARKETING_LEAD,
  )
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Dashboard Monthly Analytics' })
  @ResponseMessage('Dashboard analytics retrieved')
  async getDashboardAnalytics(@Query() query: DashboardAnalyticsQueryDto) {
    return this.adminService.getDashboardAnalytics(query.year);
  }

  @Get('transactions')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get platform-wide transaction history and metrics' })
  @ResponseMessage('Platform transactions retrieved successfully')
  async getPlatformTransactions(
    @Query() query: PlatformTransactionFiltersDto,
    @CurrentUser() staff: { roles?: UserRole[] },
  ) {
    const result = await this.adminService.getPlatformTransactions(query);
    if (canSeeRevenue(staff?.roles)) return result;
    return {
      ...result,
      transactions: result.transactions.map((t: { meta?: unknown }) => withoutBillRevenue(t)),
      metrics: { ...result.metrics, revenueGenerated: null },
    };
  }

  @Get('transactions/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get details of a specific transaction' })
  @ResponseMessage('Transaction details retrieved successfully')
  async getTransactionDetails(
    @Param('id') transactionId: string,
    @CurrentUser() staff: { roles?: UserRole[] },
  ) {
    const tx = await this.adminService.getTransactionById(transactionId);
    return canSeeRevenue(staff?.roles) ? tx : withoutBillRevenue(tx);
  }

  @Get('profile')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...STAFF_ROLES, UserRole.PAYMENT_ASSISTANT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get Admin Profile' })
  @ResponseMessage('Admin profile retrieved successfully')
  async getProfile(@CurrentUser('id') adminId: string) {
    return this.adminService.getAdminProfile(adminId);
  }

  @Patch('profile')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...STAFF_ROLES, UserRole.PAYMENT_ASSISTANT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Update Admin Profile' })
  @ResponseMessage('Admin profile updated successfully')
  async updateProfile(
    @CurrentUser('id') adminId: string,
    @Body() dto: UpdateAdminProfileDto,
  ) {
    return this.adminService.updateAdminProfile(adminId, dto);
  }

  // ─── Admins ───────────────────────────────────────────────────────────────

  @Get('admins')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all admins with filtering and pagination' })
  @ResponseMessage('Admins retrieved successfully')
  async getAdmins(@Query() query: GetAdminsDto) {
    return this.adminService.getAdmins(query);
  }

  @Get('admins/metrics')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get admin metrics' })
  @ResponseMessage('Admin metrics retrieved successfully')
  async getAdminsMetrics() {
    return this.adminService.getAdminsMetrics();
  }

  @Get('admins/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get detailed admin information by ID' })
  @ResponseMessage('Admin details retrieved successfully')
  async getAdminDetails(@Param('id') adminId: string) {
    return this.adminService.getAdminById(adminId);
  }

  @Patch('admins/:id/suspend')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Suspend an admin account' })
  @ResponseMessage('Admin suspended successfully')
  async suspendAdmin(@Param('id') adminId: string) {
    return this.adminService.suspendAdmin(adminId);
  }

  @Patch('admins/:id/deactivate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Deactivate an admin account' })
  @ResponseMessage('Admin deactivated successfully')
  async deactivateAdmin(@Param('id') adminId: string) {
    return this.adminService.deactivateAdmin(adminId);
  }

  @Patch('admins/:id/activate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Activate a restricted admin account' })
  @ResponseMessage('Admin activated successfully')
  async activateAdmin(@Param('id') adminId: string) {
    return this.adminService.activateAdmin(adminId);
  }

  // ─── Users ────────────────────────────────────────────────────────────────

  @Get('users/metrics')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.COMPLIANCE_LEAD,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
    UserRole.MARKETING_LEAD,
  )
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get user metrics (counts by status + new this month)' })
  @ResponseMessage('User metrics retrieved successfully')
  async getUsersMetrics() {
    return this.adminService.getUsersMetrics();
  }

  @Get('users/locations')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.COMPLIANCE_LEAD,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
    UserRole.MARKETING_LEAD,
  )
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Customers counted by country, state, LGA or city',
  })
  @ResponseMessage('Customer locations retrieved')
  async getUserLocations(@Query() query: UserLocationsQueryDto) {
    return this.adminService.getUserLocations(query);
  }

  @Get('users')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE, UserRole.COMPLIANCE_LEAD)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get all users with filtering and pagination' })
  @ResponseMessage('Users retrieved successfully')
  async getUsers(@Query() query: GetUsersDto) {
    return this.adminService.getUsers(query);
  }

  @Get('users/export')
  @UseGuards(JwtAuthGuard, RolesGuard)
  // A bulk download of every customer is not needed to solve one customer's problem.
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Export all users as CSV' })
  async exportUsers(@Query() query: GetUsersDto, @Res() res: Response) {
    const { csv, filename } = await this.adminService.exportUsersAsCSV(query);
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }

  @Get('users/identity-duplicates')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.COMPLIANCE_LEAD)
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Accounts that look like one person',
    description:
      'Groups accounts of one kind that share a BVN/NIN, the phone on their identity record, or name and date of birth. Numbers and phones are masked.',
  })
  @ResponseMessage('Possible duplicate accounts retrieved')
  async getIdentityDuplicates(@Query() query: IdentityDuplicatesQueryDto) {
    return this.identityDuplicates.report(query.kind ?? 'personal');
  }

  @Get(':owner/:id/identity-number')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.COMPLIANCE_LEAD)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Reveal a full BVN/NIN',
    description: 'owner is users or assistants. Every other response masks the number; each reveal is audit-logged.',
  })
  @ResponseMessage('Identity number retrieved')
  async revealIdentityNumber(
    @Param('owner') owner: string,
    @Param('id') id: string,
    @CurrentUser() admin: { id: string; roles?: string[] },
    @NestRequest() req: Request,
  ) {
    const kinds: Record<string, IdentityOwner> = { users: 'user', assistants: 'assistant' };
    const kind = kinds[owner];
    if (!kind) throw new NotFoundException('Not found');
    return this.identityReveal.reveal(kind, id, {
      adminId: admin.id,
      role: admin.roles?.[0],
      ipAddress: getUserIpAddress(req),
      userAgent: req.headers['user-agent'],
    });
  }

  @Get('users/:id/referrals')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Who referred this customer, and whom they have referred' })
  @ResponseMessage('Referrals retrieved successfully')
  async getUserReferrals(@Param('id') userId: string) {
    return this.adminReferrals.forUser(userId);
  }

  @Get('users/:id')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE, UserRole.COMPLIANCE_LEAD)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get detailed user information by section' })
  @ResponseMessage('User details retrieved successfully')
  async getUserDetails(
    @Param('id') userId: string,
    @Query() query: GetUserByIdQueryDto,
  ) {
    return this.adminService.getUserDetails(userId, query);
  }

  @Patch('users/:id/suspend')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Suspend a user account' })
  @ResponseMessage('User suspended successfully')
  async suspendUser(@Param('id') userId: string) {
    return this.adminService.suspendUser(userId);
  }

  @Patch('users/:id/deactivate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Deactivate a user account' })
  @ResponseMessage('User deactivated successfully')
  async deactivateUser(@Param('id') userId: string) {
    return this.adminService.deactivateUser(userId);
  }

  @Patch('users/:id/activate')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Activate a restricted user account' })
  @ResponseMessage('User activated successfully')
  async activateUser(@Param('id') userId: string) {
    return this.adminService.activateUser(userId);
  }

  // ─── Invitations ──────────────────────────────────────────────────────────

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
  @ResponseMessage('Admin authenticated')
  async authenticate(@Body() dto: LoginAuthenticateDto) {
    const data = await this.adminService.authenticateAdmin(dto.identity, dto.password);
    return data;
  }

  @Post('auth/login/request-otp')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Login — Request OTP',
    description: 'Request a new email OTP for login verification.',
  })
  @ResponseMessage('Verification code sent')
  async requestLoginOtp(@Body() dto: LoginCheckDto) {
    await this.adminService.requestLoginOtp(dto.identity);
  }

  @Post('auth/login/mfa-verify')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Login Step 3 — Final Verification',
    description: 'Submit administrative OTP or Login Code to receive session token.',
  })
  @ResponseMessage('Admin Login successful')
  async mfaVerify(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
    @Body() dto: AdminLoginVerifyDto,
  ) {
    const ipAddress = getUserIpAddress(req);
    const userAgent = req.headers['user-agent'];

    const { refreshToken, ...result } = await this.adminService.verifyAdminMfa(
      dto.identity,
      dto.method,
      dto.code,
      ipAddress,
      userAgent,
    );

    res.cookie('refresh_token', refreshToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin',
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    });

    return result;
  }

  @Post('auth/token/refresh')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate Admin Refresh Token',
    description:
      'Rotate the admin refresh token delivered via HttpOnly cookie and return a new access token.',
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
      const { accessToken, newRawToken } =
        await this.adminService.rotateAdminRefreshToken(refreshToken);

      res.cookie('refresh_token', newRawToken, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/admin',
        maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
      });

      return { accessToken };
    } catch (error) {
      res.clearCookie('refresh_token', {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/api/v1/admin',
      });
      if (error instanceof UnauthorizedException) throw error;
      throw new UnauthorizedException('Could not refresh token');
    }
  }

  @Post('auth/logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Admin Logout',
    description: 'Revoke the admin refresh token and clear the browser cookie.',
  })
  @ResponseMessage('Logout successful')
  async logout(
    @NestRequest() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cookies = req.cookies as Record<string, unknown> | undefined;
    const refreshToken = cookies?.['refresh_token'];
    if (typeof refreshToken === 'string') {
      await this.adminService.logoutAdmin(refreshToken);
    }

    res.clearCookie('refresh_token', {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/v1/admin',
    });

    return null;
  }

  // ─── Password Management ──────────────────────────────────────────────────

  @Post('password/forgot')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Initiate admin password reset' })
  @ResponseMessage('If your email is registered, you will receive an OTP')
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    await this.adminService.initiatePasswordReset(dto.email);
    return null;
  }

  @Post('password/reset')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reset admin password with OTP' })
  @ResponseMessage('Password has been reset successfully')
  async resetPassword(@Body() dto: ResetPasswordDto) {
    await this.adminService.resetPassword(dto.email, dto.otp, dto.password);
    return null;
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...STAFF_ROLES, UserRole.PAYMENT_ASSISTANT)
  @Patch('password/change')
  @ApiOperation({ summary: 'Change admin password (authenticated)' })
  @ResponseMessage('Password changed successfully')
  async changePassword(
    @CurrentUser('id') adminId: string,
    @Body() dto: ChangePasswordDto,
  ) {
    await this.adminService.changePassword(
      adminId,
      dto.old_password,
      dto.new_password,
    );
    return null;
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...STAFF_ROLES, UserRole.PAYMENT_ASSISTANT)
  @Patch('login-code/set')
  @ApiOperation({ summary: 'Set admin login code (first login)' })
  @ResponseMessage('Login code set successfully')
  async setLoginCode(
    @CurrentUser('id') adminId: string,
    @Body() dto: SetLoginCodeDto,
  ) {
    await this.adminService.setLoginCode(adminId, dto.code);
    return null;
  }

  @ApiBearerAuth()
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(...STAFF_ROLES, UserRole.PAYMENT_ASSISTANT)
  @Patch('login-code/change')
  @ApiOperation({ summary: 'Change admin login code (authenticated)' })
  @ResponseMessage('Login code changed successfully')
  async changeLoginCode(
    @CurrentUser('id') adminId: string,
    @Body() dto: UpdateLoginCodeDto,
  ) {
    await this.adminService.changeLoginCode(
      adminId,
      dto.old_code,
      dto.new_code,
    );
    return null;
  }
}
