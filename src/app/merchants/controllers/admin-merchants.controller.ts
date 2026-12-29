import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, ResponseMessage, Roles } from '@common/decorators';
import { KYC_REVIEW_ROLES, UserRole } from '@common/enums/roles.enum';
import { MerchantStatus } from '../schemas/merchant.schema';
import { JwtAuthGuard } from '@app/auth/guards/jwt-auth.guard';
import { RolesGuard } from '@app/auth/guards/roles.guard';
import { AdminMerchantsService } from '../services/admin-merchants.service';
import { MerchantLedgerRecoveryService } from '../services/merchant-ledger-recovery.service';
import { MerchantFeeSweepService } from '../services/merchant-fee-sweep.service';
import { MerchantOpsAlertsService } from '../services/merchant-ops-alerts.service';
import { MerchantDocumentsService } from '../services/merchant-documents.service';
import { MerchantAccountClosureService } from '../services/merchant-account-closure.service';
import { MerchantRegistrationService } from '../services/merchant-registration.service';
import { MerchantCollectionAccountService } from '../services/merchant-collection-account.service';
import {
  CorrectRegistrationNumberDto,
  LinkCollectionAccountDto,
} from '../dtos/collection-account.dto';
import { DeclineClosureDto } from '../dtos/account-closure.dto';
import {
  AdminBusinessTransactionsQueryDto,
  AdminMerchantsQueryDto,
  ApproveMerchantDto,
  RepairLedgerDto,
  LiftReviewDto,
  PlaceUnderReviewDto,
  ResolveWithdrawalDto,
  ReviewDocumentDto,
  SuspendMerchantDto,
} from '../dtos/ledger.dto';
import { MonthQueryDto } from '../dtos/purposes.dto';
import { canSeeRevenue } from '@common/utils/revenue-visibility';
import {
  SECTORS,
  STAFF_BANDS,
  VOLUME_BANDS,
} from '../merchant-profile.catalogue';

/** Operations review of organisations (MER-03). */
@ApiTags('Admin Merchants')
@Controller('admin/merchants')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)
@ApiBearerAuth()
export class AdminMerchantsController {
  constructor(
    private readonly adminMerchantsService: AdminMerchantsService,
    private readonly ledgerRecovery: MerchantLedgerRecoveryService,
    private readonly feeSweeps: MerchantFeeSweepService,
    private readonly opsAlerts: MerchantOpsAlertsService,
    private readonly documents: MerchantDocumentsService,
    private readonly closure: MerchantAccountClosureService,
    private readonly registration: MerchantRegistrationService,
    private readonly collectionAccounts: MerchantCollectionAccountService,
  ) {}

  @Patch('withdrawals/:withdrawalId/resolve')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Settle a withdrawal the bank never gave a final answer on',
    description:
      'Only for withdrawals in NEEDS_REVIEW (or still PROCESSING). "refund" returns amount + fee to the purpose when the debit had landed; "complete" marks it paid. Audited with the admin id and reason.',
  })
  @ResponseMessage('Withdrawal resolved')
  async resolveWithdrawal(
    @CurrentUser('id') adminId: string,
    @Param('withdrawalId') withdrawalId: string,
    @Body() dto: ResolveWithdrawalDto,
  ) {
    return this.ledgerRecovery.resolveWithdrawal(
      withdrawalId,
      adminId,
      dto.action,
      dto.reason,
    );
  }

  @Get()
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.COMPLIANCE_LEAD, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({
    summary: 'List organisations (filter by status, search by name/CAC/email)',
  })
  @ResponseMessage('Organisations retrieved')
  async list(@Query() query: AdminMerchantsQueryDto) {
    return this.adminMerchantsService.list(query);
  }

  // Declared before ':id' so "overview" is never read as an organisation id.
  @Get('profile-options')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.COMPLIANCE_LEAD, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({
    summary:
      'The business profile lists (sectors of both types, staff and volume bands), for the list filters',
  })
  @ResponseMessage('Profile options retrieved')
  profileOptions() {
    return {
      sectors: { business: SECTORS.business, non_profit: SECTORS.non_profit },
      staff_bands: STAFF_BANDS,
      volume_bands: VOLUME_BANDS,
    };
  }

  @Get('overview')
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiOperation({
    summary:
      'Giving at a glance: organisations by status, a month of gifts and payouts, top organisations',
  })
  @ResponseMessage('Giving overview retrieved')
  async overview(@Query() query: MonthQueryDto) {
    return this.adminMerchantsService.overview(query.month);
  }

  // Declared before ':id' so "transactions" is never read as an organisation id.
  @Get('transactions')
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.CUSTOMER_SERVICE,
    UserRole.FINANCE_ANALYST,
    UserRole.FINANCE_MANAGER,
  )
  @ApiOperation({
    summary:
      'Every organisation’s payments received and transfers sent (Business App transactions), newest first, with totals',
  })
  @ResponseMessage('Business transactions retrieved')
  async platformTransactions(
    @Query() query: AdminBusinessTransactionsQueryDto,
    @CurrentUser() staff: { roles?: UserRole[] },
  ) {
    const result = await this.adminMerchantsService.platformTransactions(query);
    if (canSeeRevenue(staff?.roles)) return result;
    // Customer Support: the money in and out, not BridgePay's share of it.
    return {
      ...result,
      transactions: result.transactions.map((t) => ({ ...t, revenue_kobo: null })),
      metrics: { ...result.metrics, revenueGenerated: null },
    };
  }

  @Post('ops-alerts/summary')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Email operations the list of everything that needs attention now (normally daily at 08:00 Lagos)',
  })
  @ResponseMessage('Summary sent')
  async sendOpsSummary() {
    return this.opsAlerts.morningSummary();
  }

  @Get('documents/:documentId/file')
  @Roles(...KYC_REVIEW_ROLES)
  @ApiOperation({
    summary: 'Open an uploaded registration document (the file itself)',
  })
  async documentFile(
    @Param('documentId') documentId: string,
    @Res() res: Response,
  ): Promise<void> {
    const file = await this.documents.adminFile(documentId);
    res.set({
      'Content-Type': file.mime_type,
      'Content-Disposition': `inline; filename="${file.file_name.replace(/"/g, '')}"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.send(file.body);
  }

  @Patch('documents/:documentId/review')
  @Roles(...KYC_REVIEW_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve or reject an uploaded document',
    description:
      'Rejecting also works on an approved document: the organisation is asked to upload a new copy.',
  })
  @ResponseMessage('Document reviewed')
  async reviewDocument(
    @Param('documentId') documentId: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: ReviewDocumentDto,
  ) {
    return this.documents.review(documentId, adminId, dto.decision, dto.reason, dto.next_step);
  }

  @Get(':id')
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.COMPLIANCE_LEAD, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({ summary: 'One organisation with its staff' })
  @ResponseMessage('Organisation retrieved')
  async get(@Param('id') id: string) {
    return this.adminMerchantsService.get(id);
  }

  @Get(':id/ledger')
  @ApiOperation({
    summary:
      'Reconciliation per purpose plus the withdrawals and gifts awaiting review',
  })
  @ResponseMessage('Ledger retrieved')
  async ledger(@Param('id') id: string) {
    await this.adminMerchantsService.get(id); // 404 for an unknown organisation
    const [ledger, fees] = await Promise.all([
      this.ledgerRecovery.ledger(id),
      this.feeSweeps.summary(id),
    ]);
    return { ...ledger, fees };
  }

  @Get(':id/transactions')
  // Read-only: support looks up a business's payments to solve its problem.
  @Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN, UserRole.CUSTOMER_SERVICE)
  @ApiOperation({
    summary:
      'One organisation’s payments received and transfers sent for a month (?month=YYYY-MM, default this month)',
  })
  @ResponseMessage('Transactions retrieved')
  async transactions(@Param('id') id: string, @Query() query: MonthQueryDto) {
    return this.adminMerchantsService.transactions(id, query.month);
  }

  @Get(':id/documents')
  @Roles(...KYC_REVIEW_ROLES)
  @ApiOperation({
    summary:
      'The organisation’s registration documents: what is required and every upload',
  })
  @ResponseMessage('Documents retrieved')
  async documentsFor(@Param('id') id: string) {
    return this.documents.adminList(id);
  }

  @Post(':id/closure/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Close an organisation that asked to (every pocket must be ₦0, nothing in flight)',
  })
  @ResponseMessage('Organisation closed')
  async confirmClosure(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
  ) {
    return this.closure.confirmClosure(id, adminId);
  }

  @Post(':id/reopen')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Reopen a closed organisation within the grace period',
  })
  @ResponseMessage('Organisation reopened')
  async reopen(@Param('id') id: string, @CurrentUser('id') adminId: string) {
    return this.closure.reopen(id, adminId);
  }

  @Post('staff/:staffId/restore')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore a staff login deleted within the grace period',
  })
  @ResponseMessage('Login restored')
  async restoreStaff(
    @Param('staffId') staffId: string,
    @CurrentUser('id') adminId: string,
  ) {
    return this.closure.restoreStaff(staffId, adminId);
  }

  @Post(':id/closure/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Decline a closure request; the reason is shown to the organisation',
  })
  @ResponseMessage('Closure request declined')
  async declineClosure(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: DeclineClosureDto,
  ) {
    return this.closure.declineClosure(id, adminId, dto.reason);
  }

  @Get(':id/collection-account')
  @Roles(
    UserRole.SUPER_ADMIN,
    UserRole.ADMIN,
    UserRole.COMPLIANCE_LEAD,
    UserRole.CUSTOMER_SERVICE,
  )
  @ApiOperation({
    summary:
      'Why the organisation has no account number yet, and what happens next',
    description:
      "state is ready, retrying (next_retry_at says when) or needs_attention (automatic tries used up, or the organisation is closed). history lists each request sent to SafeHaven for this organisation's account, newest first, with SafeHaven's error.",
  })
  async collectionAccountStatus(@Param('id') id: string) {
    return this.registration.getCollectionAccountStatus(id);
  }

  @Get(':id/collection-account/safehaven-candidates')
  @ApiOperation({
    summary:
      "SafeHaven sub-accounts that could be this organisation's (read-only)",
    description:
      'Reads SafeHaven\'s sub-accounts (GET /accounts, up to 5,000) made since about the sign-up and not used by any customer, assistant or organisation. Name matches first. complete is false when the search stopped before the last page.',
  })
  async safeHavenCandidates(@Param('id') id: string) {
    return this.collectionAccounts.findCandidates(id);
  }

  @Post(':id/collection-account/link')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Link a SafeHaven sub-account that already exists',
    description:
      'For accounts SafeHaven created without sending us the number. The account is read again from SafeHaven by id and must be an open sub-account nobody on BridgePay uses.',
  })
  @ResponseMessage('Collection account linked')
  async linkCollectionAccount(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: LinkCollectionAccountDto,
  ) {
    return this.collectionAccounts.link(id, dto.safehaven_id, adminId);
  }

  @Patch(':id/registration-number')
  @ApiOperation({
    summary: 'Correct the CAC number before the collection account exists',
    description:
      'For a mistyped RC/BN number that SafeHaven refused (e.g. "No director match provided details"). Recorded in registration_number_changes with the reason; the retry job then asks SafeHaven again within 10 minutes.',
  })
  @ResponseMessage('CAC number corrected')
  async correctRegistrationNumber(
    @Param('id') id: string,
    @CurrentUser('id') adminId: string,
    @Body() dto: CorrectRegistrationNumberDto,
  ) {
    return this.collectionAccounts.correctRegistrationNumber(
      id,
      dto.registration_number,
      dto.reason,
      adminId,
    );
  }

  @Post(':id/collection-account')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Ask SafeHaven again for the organisation's collection account number",
    description:
      'For organisations whose account SafeHaven did not open at sign-up (the app says "Your account number is being set up"). A job also retries automatically. On failure, SafeHaven\'s error is returned and saved as account_provision_error.',
  })
  @ResponseMessage('Collection account ready')
  async provisionCollectionAccount(@Param('id') id: string) {
    await this.adminMerchantsService.get(id);
    return this.registration.provisionCollectionAccount(id);
  }

  @Post(':id/fee-sweep')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      "Sweep this organisation's earned fees to the revenue account now (normally swept as each fee is earned, with a 10-minute backfill)",
  })
  @ResponseMessage('Fee sweep run')
  async sweepFees(@Param('id') id: string) {
    await this.adminMerchantsService.get(id);
    return this.feeSweeps.sweepOne(id);
  }

  @Post(':id/ledger/repair')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Set each purpose balance to what the ledger proves it should be; clears reviewed gifts',
  })
  @ResponseMessage('Ledger repaired')
  async repairLedger(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: RepairLedgerDto,
  ) {
    await this.adminMerchantsService.get(id);
    return this.ledgerRecovery.repairBalances(id, adminId, dto.reason);
  }

  @Patch(':id/approve')
  @Roles(...KYC_REVIEW_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Approve an organisation and set its verified settlement account',
    description:
      'Runs a SafeHaven name enquiry on the account, then activates the organisation so it can withdraw.',
  })
  @ResponseMessage('Organisation approved')
  async approve(
    @CurrentUser() admin: { id: string; roles?: UserRole[] },
    @Param('id') id: string,
    @Body() dto: ApproveMerchantDto,
  ) {
    // Compliance approves new organisations after KYB. Reinstating a
    // suspended one, or changing an active one's settlement account, stays
    // with admins.
    const isAdmin = admin.roles?.some((r) => r === UserRole.SUPER_ADMIN || r === UserRole.ADMIN);
    if (!isAdmin) {
      const { merchant } = await this.adminMerchantsService.get(id);
      if (merchant.status !== MerchantStatus.PENDING_APPROVAL) {
        throw new ForbiddenException('Only an admin can reinstate or change an approved organisation.');
      }
    }
    return this.adminMerchantsService.approve(id, admin.id, dto);
  }

  @Patch(':id/suspend')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Suspend an organisation (blocks sign-in and withdrawals)',
  })
  @ResponseMessage('Organisation suspended')
  async suspend(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: SuspendMerchantDto,
  ) {
    return this.adminMerchantsService.suspend(id, adminId, dto.reason);
  }

  @Patch(':id/review-hold')
  @Roles(...KYC_REVIEW_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Put an organisation under review (compliance hold)',
    description:
      'The organisation can still sign in, see its balance, receive payments into its account number and upload documents, but transfers and withdrawals are paused. The reason is kept for operations only.',
  })
  @ResponseMessage('Organisation put under review')
  async placeUnderReview(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: PlaceUnderReviewDto,
  ) {
    return this.adminMerchantsService.placeUnderReview(id, adminId, dto.reason);
  }

  @Patch(':id/review-hold/lift')
  @Roles(...KYC_REVIEW_ROLES)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'End a compliance hold',
    description:
      'Returns the organisation to the status it had before the hold (active, or pending approval).',
  })
  @ResponseMessage('Review lifted')
  async liftReview(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: LiftReviewDto,
  ) {
    return this.adminMerchantsService.liftReview(id, adminId, dto.note);
  }
}
