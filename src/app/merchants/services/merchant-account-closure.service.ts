import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import { Purpose, PurposeDocument } from '../schemas/purpose.schema';
import {
  OPEN_WITHDRAWAL_STATUSES,
  Withdrawal,
  WithdrawalDocument,
} from '../schemas/withdrawal.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditDocument,
  PendingCreditStatus,
} from '../schemas/merchant-pending-credit.schema';
import {
  MerchantDeviceCredential,
  MerchantDeviceCredentialDocument,
} from '../schemas/merchant-device-credential.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { MerchantsService } from './merchants.service';
import { IdentityDuplicatesService } from '../../identity-duplicates/identity-duplicates.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepDocument,
} from '../schemas/merchant-fee-sweep.schema';
import { DAY_MS } from '../../../common/constants/time';

/** Same setting, and default, as the consumer app's account deletion. */
const DEFAULT_GRACE_DAYS = 30;
/**
 * Identification records are kept at least 5 years after the relationship
 * ends (Money Laundering (Prevention and Prohibition) Act 2022, CBN AML/CFT
 * regulations), for the CBN, NFIU and law enforcement (EFCC and others).
 */
const DEFAULT_RECORD_RETENTION_DAYS = 1_826;
const PURGE_BATCH = 100;

export type DeleteAccountResult =
  | { outcome: 'deleted'; deletion_scheduled_for: Date }
  | { outcome: 'closure_requested'; closure_requested_at: Date };

/**
 * Deleting a merchant account (App Store 5.1.1(v), Google Play).
 *
 * A staff member's own account is deactivated at once (signed out
 * everywhere). For the grace period (ACCOUNT_DELETION_GRACE_DAYS, 30 by
 * default) operations can restore it; then the login is released (the email
 * can sign up again; the original is archived). The identity record (name,
 * phone, BVN/NIN, date of birth) is kept for the AML record-keeping period
 * (MERCHANT_RECORD_RETENTION_DAYS, 5 years by default) and only then
 * anonymised, so it is there when the CBN, NFIU or law enforcement ask. The owner can't delete the organisation's only
 * owner account that way: they ask to close the organisation, allowed only
 * once every pocket is ₦0 and no money is in flight, and operations confirm
 * it. Payments, transfers and the ledger are never deleted: financial
 * records are kept for the statutory period.
 */
@Injectable()
export class MerchantAccountClosureService {
  private readonly logger = new Logger(MerchantAccountClosureService.name);

  constructor(
    @InjectModel(MerchantUser.name)
    private readonly userModel: Model<MerchantUserDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(MerchantPendingCredit.name)
    private readonly pendingCreditModel: Model<MerchantPendingCreditDocument>,
    @InjectModel(MerchantDeviceCredential.name)
    private readonly deviceCredentialModel: Model<MerchantDeviceCredentialDocument>,
    @InjectModel(MerchantFeeSweep.name)
    private readonly feeSweepModel: Model<MerchantFeeSweepDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly notifications: MerchantNotificationsService,
    private readonly refreshTokens: RefreshTokenService,
    private readonly sessions: SessionService,
    private readonly config: ConfigService,
    private readonly identityDuplicates: IdentityDuplicatesService,
  ) {}

  // ─── The app ──────────────────────────────────────────────────────────────

  /** What Settings → Delete account shows before anything is confirmed. */
  async status(staffId: string) {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    const isOwner = staff.role === MerchantRole.OWNER;
    return {
      kind: isOwner
        ? ('close_organisation' as const)
        : ('delete_login' as const),
      grace_days: this.graceDays(),
      closure_requested_at: merchant.closure_requested_at ?? null,
      blockers: isOwner ? await this.closureBlockers(merchant) : [],
    };
  }

  /** Settings → Delete account, confirmed with the account password. */
  async deleteMyAccount(
    staffId: string,
    password: string,
    reason?: string | null,
  ): Promise<DeleteAccountResult> {
    const staff = await this.merchantsService.verifyPassword(staffId, password);
    const { merchant } = await this.merchantsService.getContext(staffId);

    if (staff.role !== MerchantRole.OWNER) {
      const scheduled = await this.deactivate(staff, 'deleted their account');
      this.notifications.notify({
        merchantId: merchant._id.toString(),
        type: MerchantNotificationType.ACCOUNT,
        title: 'A team member deleted their account',
        message: `${staff.firstname} ${staff.lastname} deleted their BridgePay login and can no longer sign in to ${merchant.name}.`,
      });
      return { outcome: 'deleted', deletion_scheduled_for: scheduled };
    }

    if (merchant.closure_requested_at) {
      return {
        outcome: 'closure_requested',
        closure_requested_at: merchant.closure_requested_at,
      };
    }
    const blockers = await this.closureBlockers(merchant);
    if (blockers.length > 0) {
      throw new CustomException(
        blockers.join(' '),
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    const at = new Date();
    await this.merchantModel.updateOne(
      { _id: merchant._id, closure_requested_at: null },
      {
        $set: {
          closure_requested_at: at,
          closure_requested_by: staffId,
          closure_reason: reason?.trim().slice(0, 500) || null,
        },
      },
    );
    this.notifications.notify({
      merchantId: merchant._id.toString(),
      type: MerchantNotificationType.ACCOUNT,
      title: 'Closure requested',
      message: `${staff.firstname} asked BridgePay to close ${merchant.name}. BridgePay will confirm within 2 working days. Until then the account works as normal, and the request can be cancelled from Settings.`,
    });
    this.logger.warn(
      `Closure requested for merchant ${merchant._id.toString()} by ${staffId}`,
    );
    return { outcome: 'closure_requested', closure_requested_at: at };
  }

  async cancelClosure(staffId: string): Promise<{ cancelled: true }> {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    if (staff.role !== MerchantRole.OWNER) {
      throw new CustomException(
        'Only the Super Admin can cancel the closure request.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    await this.merchantModel.updateOne(
      { _id: merchant._id, closed_at: null },
      {
        $set: {
          closure_requested_at: null,
          closure_requested_by: null,
          closure_reason: null,
        },
      },
    );
    return { cancelled: true };
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /** Confirms a closure request: the organisation and every login close. */
  async confirmClosure(merchantId: string, adminId: string) {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant) throw new NotFoundException('Organisation not found');
    if (!merchant.closure_requested_at) {
      throw new CustomException(
        'This organisation has not asked to close.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    const blockers = await this.closureBlockers(merchant);
    if (blockers.length > 0) {
      throw new CustomException(
        blockers.join(' '),
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    const closedAt = new Date();
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      { $set: { status: MerchantStatus.DEACTIVATED, closed_at: closedAt } },
    );

    const staff = await this.userModel.find({
      merchant_id: merchantId,
      purged_at: null,
    });
    let scheduled: Date | null = null;
    for (const member of staff) {
      scheduled = await this.deactivate(member, 'organisation closed');
    }
    this.logger.warn(
      `Merchant ${merchantId} closed by admin ${adminId}; ${staff.length} login(s) deactivated`,
    );
    return {
      status: MerchantStatus.DEACTIVATED,
      closed_at: closedAt,
      deletion_scheduled_for: scheduled,
    };
  }

  /**
   * Undoes a deletion within the grace period: the login can sign in again
   * (with a password reset, since tokens were revoked). After the grace
   * period the login has been released and can't be restored.
   */
  async restoreStaff(staffId: string, adminId: string) {
    const staff = await this.userModel.findById(staffId);
    if (!staff || !staff.deleted_at) {
      throw new NotFoundException('No deleted login with that id');
    }
    if (staff.login_released_at) {
      throw new CustomException(
        'The grace period has ended and this login was released. The person can sign up again or be invited.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    await this.userModel.updateOne(
      { _id: staff._id },
      {
        $set: {
          is_deactivated: false,
          status: UserStatus.ACTIVE,
          deleted_at: null,
          deletion_scheduled_for: null,
          records_purge_after: null,
        },
      },
    );
    this.logger.warn(`Merchant staff ${staffId} restored by admin ${adminId}`);
    return { restored: true };
  }

  /**
   * Reopens a closed organisation within the grace period, restoring every
   * login that closed with it and hasn't been released.
   */
  async reopen(merchantId: string, adminId: string) {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant?.closed_at) {
      throw new NotFoundException('This organisation is not closed');
    }
    const logins = await this.userModel.find({
      merchant_id: merchantId,
      deleted_at: { $gte: merchant.closed_at },
      login_released_at: null,
    });
    if (logins.length === 0) {
      throw new CustomException(
        'The grace period has ended: the logins were released, so the organisation can’t be reopened.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      {
        $set: {
          status: MerchantStatus.ACTIVE,
          closed_at: null,
          closure_requested_at: null,
          closure_requested_by: null,
          closure_reason: null,
        },
      },
    );
    for (const login of logins) {
      await this.restoreStaff(login._id.toString(), adminId);
    }
    this.logger.warn(`Merchant ${merchantId} reopened by admin ${adminId}`);
    return { status: MerchantStatus.ACTIVE, restored_logins: logins.length };
  }

  /** Declines a closure request; the organisation is told why. */
  async declineClosure(merchantId: string, adminId: string, reason: string) {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant?.closure_requested_at) {
      throw new NotFoundException('No closure request for this organisation');
    }
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      {
        $set: {
          closure_requested_at: null,
          closure_requested_by: null,
          closure_reason: null,
        },
      },
    );
    this.notifications.notify({
      merchantId,
      type: MerchantNotificationType.ACCOUNT,
      title: 'Closure not completed',
      message: `BridgePay couldn’t close ${merchant.name}: ${reason.trim()}`,
    });
    this.logger.warn(`Closure of ${merchantId} declined by admin ${adminId}`);
    return { declined: true };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Why the organisation can't close yet; empty when it can. */
  async closureBlockers(merchant: MerchantDocument): Promise<string[]> {
    const merchantId = merchant._id.toString();
    const [withMoney, inFlight, unconfirmed, moving, sweeping] =
      await Promise.all([
        // Any pocket not at exactly zero, deleted ones included: money in a
        // deleted pocket is still the organisation's.
        this.purposeModel
          .find({ merchant_id: merchantId, balance_kobo: { $ne: 0 } })
          .select('name')
          .lean(),
        this.withdrawalModel.countDocuments({
          merchant_id: merchantId,
          status: { $in: OPEN_WITHDRAWAL_STATUSES },
        }),
        this.pendingCreditModel.countDocuments({
          merchant_id: merchantId,
          status: {
            $in: [
              PendingCreditStatus.PENDING,
              PendingCreditStatus.NEEDS_REVIEW,
            ],
          },
        }),
        this.purposeModel.countDocuments({
          merchant_id: merchantId,
          'pending_moves.0': { $exists: true },
        }),
        this.feeSweepModel.countDocuments({
          merchant_id: merchantId,
          status: {
            $in: [
              FeeSweepStatus.PENDING,
              FeeSweepStatus.PROCESSING,
              FeeSweepStatus.NEEDS_REVIEW,
            ],
          },
        }),
      ]);
    const blockers: string[] = [];
    if (withMoney.length > 0) {
      blockers.push(
        `Move out the money first: ${withMoney.map((p) => p.name).join(', ')} still ${withMoney.length === 1 ? 'holds' : 'hold'} a balance.`,
      );
    }
    if (inFlight > 0) {
      blockers.push(
        `Wait for ${inFlight} transfer${inFlight === 1 ? '' : 's'} still in progress to finish.`,
      );
    }
    if (unconfirmed > 0) {
      blockers.push('A payment you received is still being confirmed.');
    }
    if (moving > 0) {
      blockers.push('Wait for money moving between your pockets to arrive.');
    }
    if (sweeping > 0) {
      blockers.push('BridgePay is still settling fees on this account.');
    }
    return blockers;
  }

  /** Signs the person out everywhere and schedules their anonymisation. */
  private async deactivate(
    staff: MerchantUserDocument,
    why: string,
  ): Promise<Date> {
    const now = new Date();
    const scheduled = new Date(now.getTime() + this.graceDays() * DAY_MS);
    const id = staff._id.toString();
    await this.userModel.updateOne(
      { _id: staff._id },
      {
        $set: {
          is_deactivated: true,
          status: UserStatus.DEACTIVATED,
          deleted_at: now,
          deletion_scheduled_for: scheduled,
          records_purge_after: new Date(
            now.getTime() + this.retentionDays() * DAY_MS,
          ),
          push_tokens: [],
        },
        $unset: {
          password_reset_token_hash: 1,
          password_reset_expires_at: 1,
          transaction_pin: 1,
        },
      },
    );
    await Promise.all([
      this.refreshTokens.revokeAllForUser(id),
      this.sessions.revokeAllSessionsForUser(id),
      this.deviceCredentialModel.updateMany(
        { staff_id: id, revoked_at: null },
        { $set: { revoked_at: now, revoke_reason: why } },
      ),
    ]);
    this.logger.log(
      `Merchant staff ${id} deactivated (${why}); anonymised on ${scheduled.toISOString()}`,
    );
    return scheduled;
  }

  private retentionDays(): number {
    const raw = Number(
      this.config.get<string>('MERCHANT_RECORD_RETENTION_DAYS'),
    );
    // Never shorter than the legal minimum, whatever the setting says.
    return Number.isFinite(raw) && raw >= DEFAULT_RECORD_RETENTION_DAYS
      ? raw
      : DEFAULT_RECORD_RETENTION_DAYS;
  }

  private graceDays(): number {
    const raw = Number(this.config.get<string>('ACCOUNT_DELETION_GRACE_DAYS'));
    return Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_GRACE_DAYS;
  }

  // ─── After the grace period, and after the retention period ─────────────

  @Cron(CronExpression.EVERY_HOUR)
  async runScheduled(): Promise<void> {
    try {
      await this.releaseDueLogins();
      await this.purgeDueRecords();
    } catch (err) {
      this.logger.error(
        `Account deletion job failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Grace period over: the login can't be restored and its email is freed
   * for a new account. The original email moves to archived_email; nothing
   * that identifies the person is removed.
   */
  async releaseDueLogins(now: Date = new Date()): Promise<number> {
    const due = await this.userModel
      .find({
        is_deactivated: true,
        login_released_at: null,
        deletion_scheduled_for: { $ne: null, $lte: now },
      })
      .select('_id email')
      .limit(PURGE_BATCH)
      .lean();
    for (const { _id, email } of due) {
      await this.userModel.updateOne(
        { _id, login_released_at: null },
        {
          $set: {
            archived_email: email,
            email: `deleted-${_id.toString()}@deleted.bridgepay.invalid`,
            password: await bcrypt.hash(randomBytes(32).toString('hex'), 10),
            push_tokens: [],
            login_released_at: now,
          },
        },
      );
    }
    if (due.length > 0) {
      this.logger.log(`Released ${due.length} deleted merchant login(s)`);
    }
    return due.length;
  }

  /**
   * Record-keeping period over: removes what identifies the person. The
   * record stays (with its id), so every payment and transfer still points
   * somewhere; the organisation and its financial records are untouched.
   */
  async purgeDueRecords(now: Date = new Date()): Promise<number> {
    const due = await this.userModel
      .find({
        is_deactivated: true,
        purged_at: null,
        records_purge_after: { $ne: null, $lte: now },
      })
      .select('_id identity_number')
      .limit(PURGE_BATCH)
      .lean();
    for (const { _id, identity_number } of due) {
      await this.userModel.updateOne(
        { _id, purged_at: null },
        {
          $set: {
            email: `deleted-${_id.toString()}@deleted.bridgepay.invalid`,
            firstname: 'Deleted',
            lastname: 'user',
            gender: null,
            ip_addresses: [],
            archived_email: null,
            purged_at: now,
          },
          $unset: {
            middlename: 1,
            dob: 1,
            phone: 1,
            identity_number: 1,
            safehaven_identity_id: 1,
          },
        },
      );
      await this.identityDuplicates.forget('business', identity_number);
    }
    if (due.length > 0) {
      this.logger.log(`Anonymised ${due.length} merchant identity record(s)`);
    }
    return due.length;
  }
}
