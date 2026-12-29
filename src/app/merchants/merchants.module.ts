import { IdentityDuplicatesModule } from '../identity-duplicates/identity-duplicates.module';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import { KYCModule } from '../master/kyc/kyc.module';
import { MerchantTransfersController } from './controllers/merchant-transfers.controller';
import { MerchantTransfersService } from './services/merchant-transfers.service';
import { MerchantProfileService } from './services/merchant-profile.service';
import { MerchantProfileController } from './controllers/merchant-profile.controller';
import { SettlementAccountService } from './services/settlement-account.service';
import {
  AdminSettlementRequestsController,
  SettlementAccountController,
} from './controllers/settlement-account.controller';
import {
  SettlementRequest,
  SettlementRequestSchema,
} from './schemas/settlement-request.schema';
import { PayLinkHoldService } from './services/pay-link-hold.service';
import { TransferRequestsService } from './services/transfer-requests.service';
import {
  TransferRequest,
  TransferRequestSchema,
} from './schemas/transfer-request.schema';
import { PurposeMovesService } from './services/purpose-moves.service';
import { PurposeMove, PurposeMoveSchema } from './schemas/purpose-move.schema';
import { MerchantTransferLimitsService } from './services/merchant-transfer-limits.service';
import { FeeService } from '../transfers/services/fee.service';
import {
  RegistrationSession,
  RegistrationSessionSchema,
} from '../auth/schemas/registration-session.schema';
import { Merchant, MerchantSchema } from './schemas/merchant.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Assistant,
  AssistantSchema,
} from '../assistants/schemas/assistant.schema';
import { MerchantCollectionAccountService } from './services/merchant-collection-account.service';
import {
  MerchantUser,
  MerchantUserSchema,
} from './schemas/merchant-user.schema';
import { Purpose, PurposeSchema } from './schemas/purpose.schema';
import { Donation, DonationSchema } from './schemas/donation.schema';
import {
  MerchantNotification,
  MerchantNotificationSchema,
} from './schemas/merchant-notification.schema';
import {
  Withdrawal,
  WithdrawalQuote,
  WithdrawalQuoteSchema,
  WithdrawalSchema,
} from './schemas/withdrawal.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditSchema,
} from './schemas/merchant-pending-credit.schema';
import { MerchantRegistrationService } from './services/merchant-registration.service';
import { MerchantAuthService } from './services/merchant-auth.service';
import { MerchantStaffService } from './services/merchant-staff.service';
import { MerchantFeeSweepService } from './services/merchant-fee-sweep.service';
import { MerchantPushService } from './services/merchant-push.service';
import { MerchantOpsAlertsService } from './services/merchant-ops-alerts.service';
import { RevenueReportService } from './services/revenue-report.service';
import { AdminRevenueController } from './controllers/admin-revenue.controller';
import {
  FeeCollection,
  FeeCollectionSchema,
} from '../transfers/schemas/fee-collection.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import { MerchantDocumentsService } from './services/merchant-documents.service';
import { MerchantBeneficiariesService } from './services/merchant-beneficiaries.service';
import { MerchantLogoService } from './services/merchant-logo.service';
import { MerchantLogoController } from './controllers/merchant-logo.controller';
import { MerchantAccountClosureService } from './services/merchant-account-closure.service';
import { MerchantAccountController } from './controllers/merchant-account.controller';
import {
  MerchantBeneficiary,
  MerchantBeneficiarySchema,
} from './schemas/merchant-beneficiary.schema';
import { MerchantDocumentStore } from './services/merchant-document-store';
import { MerchantDocumentsController } from './controllers/merchant-documents.controller';
import {
  MerchantKycDocument,
  MerchantKycDocumentSchema,
} from './schemas/merchant-document.schema';
import {
  MerchantOpsAlert,
  MerchantOpsAlertSchema,
} from './schemas/merchant-ops-alert.schema';
import {
  MerchantDeviceCredential,
  MerchantDeviceCredentialSchema,
} from './schemas/merchant-device-credential.schema';
import {
  MerchantFeeSweep,
  MerchantFeeSweepSchema,
} from './schemas/merchant-fee-sweep.schema';
import { MerchantStaffController } from './controllers/merchant-staff.controller';
import { MerchantBiometricController } from './controllers/merchant-biometric.controller';
import { MerchantsService } from './services/merchants.service';
import { MerchantActivityService } from './services/merchant-activity.service';
import { PurposesService } from './services/purposes.service';
import { DonationsService } from './services/donations.service';
import { WithdrawalsService } from './services/withdrawals.service';
import { AdminMerchantsService } from './services/admin-merchants.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { MerchantLedgerRecoveryService } from './services/merchant-ledger-recovery.service';
import { MerchantRegistrationController } from './controllers/merchant-registration.controller';
import { MerchantAuthController } from './controllers/merchant-auth.controller';
import { MerchantsController } from './controllers/merchants.controller';
import { PurposesController } from './controllers/purposes.controller';
import { PayLinksController } from './controllers/pay-links.controller';
import { PurposeShareService } from './services/purpose-share.service';
import { PayLinkPaymentsService } from './services/pay-link-payments.service';
import {
  Setting,
  SettingSchema,
} from '../master/settings/schemas/setting.schema';
import { AdminPayLinksController } from './controllers/admin-pay-links.controller';
import {
  PayLinkPayment,
  PayLinkPaymentSchema,
} from './schemas/pay-link-payment.schema';
import {
  DonationsController,
  TransactionsController,
  WithdrawalsController,
} from './controllers/ledger.controller';
import { AdminMerchantsController } from './controllers/admin-merchants.controller';
import { MerchantNotificationsController } from './controllers/merchant-notifications.controller';
import { OrganisationTypesController } from './controllers/organisation-types.controller';

import {
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { ReferralModule } from '../referral/referral.module';
import { MerchantReferralsController } from './controllers/merchant-referrals.controller';
/**
 * Organisations (churches, mosques, NGOs…) that receive giving through
 * BridgePay: registration, staff sign-in, settings, purposes, donations and
 * withdrawals, plus the operations review endpoints. The merchant mobile app
 * and the admin dashboard are the clients; the SafeHaven webhook feeds the
 * donations ledger through DonationsService/WithdrawalsService.
 */
@Module({
  imports: [
    IdentityDuplicatesModule,
    MongooseModule.forFeature([
      { name: Merchant.name, schema: MerchantSchema },
      { name: MerchantUser.name, schema: MerchantUserSchema },
      { name: Purpose.name, schema: PurposeSchema },
      { name: Donation.name, schema: DonationSchema },
      { name: MerchantNotification.name, schema: MerchantNotificationSchema },
      { name: Withdrawal.name, schema: WithdrawalSchema },
      { name: MerchantPendingCredit.name, schema: MerchantPendingCreditSchema },
      { name: MerchantFeeSweep.name, schema: MerchantFeeSweepSchema },
      { name: MerchantOpsAlert.name, schema: MerchantOpsAlertSchema },
      { name: MerchantKycDocument.name, schema: MerchantKycDocumentSchema },
      { name: MerchantBeneficiary.name, schema: MerchantBeneficiarySchema },
      {
        name: MerchantDeviceCredential.name,
        schema: MerchantDeviceCredentialSchema,
      },
      { name: WithdrawalQuote.name, schema: WithdrawalQuoteSchema },
      { name: TransferRequest.name, schema: TransferRequestSchema },
      { name: SettlementRequest.name, schema: SettlementRequestSchema },
      { name: PurposeMove.name, schema: PurposeMoveSchema },
      // Shared with consumer registration so its session guard works here.
      { name: RegistrationSession.name, schema: RegistrationSessionSchema },
      // Read by MerchantOpsAlertsService: customer credits SafeHaven never
      // confirmed and wallets a SafeHaven charge took below zero.
      { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: PayLinkPayment.name, schema: PayLinkPaymentSchema },
      // pay_link_revenue_from: which pay link fees go to the revenue account.
      { name: Setting.name, schema: SettingSchema },
      // Customer sweeps SafeHaven never settled (ops alerts).
      { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
      { name: FeeCollection.name, schema: FeeCollectionSchema },
      { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
    ]),
    SafeHavenModule,
    AuditModule,
    // TierService: the Business Level 1–3 caps that bound transfers, by SafeHaven KYC level.
    KYCModule,
    // Referral codes and commissions (shared with the personal app).
    ReferralModule,
  ],
  controllers: [
    MerchantProfileController,
    SettlementAccountController,
    AdminSettlementRequestsController,
    MerchantRegistrationController,
    MerchantAuthController,
    MerchantsController,
    MerchantReferralsController,
    MerchantStaffController,
    MerchantBiometricController,
    MerchantDocumentsController,
    MerchantLogoController,
    MerchantAccountController,
    PurposesController,
    PayLinksController,
    AdminPayLinksController,
    DonationsController,
    TransactionsController,
    WithdrawalsController,
    MerchantTransfersController,
    AdminMerchantsController,
    AdminRevenueController,
    MerchantNotificationsController,
    OrganisationTypesController,
  ],
  providers: [
    MerchantRegistrationService,
    MerchantCollectionAccountService,
    MerchantAuthService,
    MerchantStaffService,
    MerchantFeeSweepService,
    MerchantPushService,
    MerchantOpsAlertsService,
    RevenueReportService,
    MerchantDocumentsService,
    MerchantBeneficiariesService,
    MerchantLogoService,
    MerchantAccountClosureService,
    MerchantDocumentStore,
    MerchantsService,
    MerchantActivityService,
    PurposesService,
    PurposeShareService,
    PayLinkPaymentsService,
    PurposeMovesService,
    DonationsService,
    WithdrawalsService,
    MerchantTransfersService,
    TransferRequestsService,
    MerchantProfileService,
    SettlementAccountService,
    PayLinkHoldService,
    MerchantTransferLimitsService,
    AdminMerchantsService,
    MerchantNotificationsService,
    MerchantLedgerRecoveryService,
    // Stateless fee schedule shared with consumer transfers.
    FeeService,
  ],
  exports: [
    MerchantsService,
    DonationsService,
    WithdrawalsService,
    PayLinkPaymentsService,
  ],
})
export class MerchantsModule {}
