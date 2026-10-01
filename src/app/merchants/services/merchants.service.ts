import * as bcrypt from 'bcrypt';
import {
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { AuthException } from '@common/exceptions/auth.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { staffStatus } from '../staff-status';
import { migrateLegacyOrganisationTypes } from '../organisation-type.migration';
import {
  Merchant,
  MerchantDocument,
  SettlementAccount,
} from '../schemas/merchant.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';

const PASSCODE_MAX_ATTEMPTS = 5;
/** Same rule as sign-in: five wrong passwords lock the account for 15 minutes. */
const PASSWORD_MAX_ATTEMPTS = 5;
const PASSWORD_LOCK_MS = 15 * 60 * 1_000;

/** The signed-in staff member and their organisation, loaded together. */
export interface MerchantContext {
  staff: MerchantUserDocument;
  merchant: MerchantDocument;
}

/**
 * Organisation-level reads and settings shared by the merchant app's Home
 * and Settings tabs. Money movement lives in the purposes / donations /
 * withdrawals services.
 */
@Injectable()
export class MerchantsService implements OnModuleInit {
  private readonly logger = new Logger(MerchantsService.name);
  private readonly BCRYPT_ROUNDS = 10;

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly activity: MerchantActivityService,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  async onModuleInit(): Promise<void> {
    const moved = await migrateLegacyOrganisationTypes(this.merchantModel);
    if (moved > 0) {
      this.logger.log(
        `Moved ${moved} organisation(s) from the old type list to non_profit`,
      );
    }
  }

  /** Resolves the JWT subject to its staff record and organisation. */
  async getContext(staffId: string): Promise<MerchantContext> {
    const staff = await this.merchantUserModel.findById(staffId);
    if (!staff) throw new NotFoundException('Account not found');
    const merchant = await this.merchantModel.findById(staff.merchant_id);
    if (!merchant) throw new NotFoundException('Organisation not found');
    return { staff, merchant };
  }

  // ─── Dashboard ────────────────────────────────────────────────────────────

  async getDashboard(staffId: string) {
    const { staff, merchant } = await this.getContext(staffId);
    const purposes = await this.purposeModel
      .find({
        merchant_id: merchant._id.toString(),
        status: PurposeStatus.ACTIVE,
      })
      .select('balance_kobo')
      .lean();

    const totalBalanceKobo = purposes.reduce(
      (sum, p) => sum + (p.balance_kobo ?? 0),
      0,
    );
    const merchantId = merchant._id.toString();
    const [giving, recentActivity, unread] = await Promise.all([
      this.activity.givingSummary(merchantId, this.activity.monthRange()),
      this.activity.recentActivity(merchantId, { limit: 5 }),
      this.notifications.unreadCount(merchantId, staffId),
    ]);

    return {
      organisation: {
        name: merchant.name,
        logo_url: merchant.logo_url,
        // Decides the app's wording: donations for a non-profit, collections
        // for a business.
        type: merchant.type,
      },
      staff_first_name: staff.firstname,
      total_balance_kobo: totalBalanceKobo,
      currency_code: 'NGN' as const,
      collection_account: this.toCollectionView(merchant),
      giving_this_month: giving,
      unread_notifications: unread,
      recent_activity: recentActivity,
      approval_status: merchant.status,
    };
  }

  // ─── Settings ─────────────────────────────────────────────────────────────

  async getSettings(staffId: string) {
    const { staff, merchant } = await this.getContext(staffId);
    const [staffList, pinDoc] = await Promise.all([
      this.merchantUserModel
        .find({ merchant_id: merchant._id.toString(), is_deactivated: false })
        .sort({ created_at: 1 })
        .lean(),
      this.merchantUserModel
        .findById(staff._id)
        .select('+transaction_pin')
        .lean(),
    ]);

    return {
      organisation: {
        name: merchant.name,
        logo_url: merchant.logo_url,
        registration_number: merchant.registration_number,
        type: merchant.type,
      },
      me: this.toStaffMember(staff, staff._id.toString()),
      settlement_account: this.toSettlementView(merchant.settlement_account),
      staff: staffList.map((s) => this.toStaffMember(s, staff._id.toString())),
      has_passcode: Boolean(pinDoc?.transaction_pin),
      push_notifications: merchant.push_notifications,
      approval_status: merchant.status,
    };
  }

  async setPushNotifications(staffId: string, enabled: boolean): Promise<void> {
    const { merchant } = await this.getContext(staffId);
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      { $set: { push_notifications: enabled } },
    );
  }

  // ─── Transaction passcode (MER-23) ────────────────────────────────────────

  /** Sets or changes the 4-digit passcode that confirms withdrawals. */
  async setPasscode(
    staffId: string,
    newPin: string,
    currentPin?: string,
  ): Promise<void> {
    const staff = await this.merchantUserModel
      .findById(staffId)
      .select('+transaction_pin');
    if (!staff) throw new NotFoundException('Account not found');

    if (staff.transaction_pin) {
      if (!currentPin) {
        throw new ValidationException(
          'Enter your current passcode to change it.',
          { current_pin: ['Your current passcode is required.'] },
          ErrorCodes.VALIDATION_ERROR,
        );
      }
      await this.verifyPasscode(staffId, currentPin);
      if (currentPin === newPin) {
        throw new ValidationException(
          'Your new passcode must be different from the current one.',
          { new_pin: ['Choose a passcode you haven’t used before.'] },
          ErrorCodes.VALIDATION_ERROR,
        );
      }
    }

    const hashed = await bcrypt.hash(newPin, this.BCRYPT_ROUNDS);
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      { $set: { transaction_pin: hashed, transaction_pin_attempts: 0 } },
    );
    this.logger.log(
      `Transaction passcode ${staff.transaction_pin ? 'changed' : 'set'} for merchant staff ${staffId}`,
    );
  }

  /**
   * A forgotten passcode, replaced after the account password is confirmed.
   * Wrong passwords count towards the same lockout as signing in, so this
   * is no easier a way to guess a password. The staff member is told.
   */
  /**
   * Confirms the signed-in staff member's password before a sensitive change
   * (passcode reset, deleting the account). Wrong passwords count towards
   * the same lockout as sign-in: five, then 15 minutes.
   */
  async verifyPassword(
    staffId: string,
    password: string,
  ): Promise<MerchantUserDocument> {
    const staff = await this.merchantUserModel
      .findById(staffId)
      .select('+password +failed_login_attempts +login_locked_until');
    if (!staff) throw new NotFoundException('Account not found');

    if (staff.login_locked_until && staff.login_locked_until > new Date()) {
      const minutes = Math.max(
        1,
        Math.ceil((staff.login_locked_until.getTime() - Date.now()) / 60_000),
      );
      throw new ValidationException(
        `Too many incorrect passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        { password: ['Too many incorrect attempts.'] },
        ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      );
    }

    if (!(await bcrypt.compare(password, staff.password))) {
      const attempts = (staff.failed_login_attempts ?? 0) + 1;
      const locked = attempts >= PASSWORD_MAX_ATTEMPTS;
      await this.merchantUserModel.updateOne(
        { _id: staff._id },
        locked
          ? {
              $set: {
                failed_login_attempts: 0,
                login_locked_until: new Date(Date.now() + PASSWORD_LOCK_MS),
              },
            }
          : { $set: { failed_login_attempts: attempts } },
      );
      throw new ValidationException(
        locked
          ? 'Too many incorrect passwords. Try again in 15 minutes.'
          : 'That password is incorrect.',
        { password: ['Incorrect password.'] },
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }
    return staff;
  }

  async resetPasscode(
    staffId: string,
    password: string,
    newPin: string,
  ): Promise<void> {
    const staff = await this.verifyPassword(staffId, password);
    const hashed = await bcrypt.hash(newPin, this.BCRYPT_ROUNDS);
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      {
        $set: {
          transaction_pin: hashed,
          transaction_pin_attempts: 0,
          failed_login_attempts: 0,
        },
      },
    );
    this.notifications.notify({
      merchantId: staff.merchant_id,
      staffId,
      type: MerchantNotificationType.SECURITY,
      title: 'Passcode reset',
      message:
        'Your transaction passcode was reset with your password. If this wasn’t you, change your password now and contact BridgePay support.',
    });
    this.logger.log(`Transaction passcode reset for merchant staff ${staffId}`);
  }

  /**
   * Checks a passcode, counting failures. After PASSCODE_MAX_ATTEMPTS wrong
   * tries the passcode is cleared and must be set again from Settings.
   */
  async verifyPasscode(staffId: string, pin: string): Promise<void> {
    const staff = await this.merchantUserModel
      .findById(staffId)
      .select('+transaction_pin +transaction_pin_attempts');
    if (!staff) throw new NotFoundException('Account not found');
    if (!staff.transaction_pin) {
      throw new AuthException(
        'Set a transaction passcode in Settings before continuing.',
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    if (await bcrypt.compare(pin, staff.transaction_pin)) {
      if (staff.transaction_pin_attempts > 0) {
        await this.merchantUserModel.updateOne(
          { _id: staff._id },
          { $set: { transaction_pin_attempts: 0 } },
        );
      }
      return;
    }

    const attempts = (staff.transaction_pin_attempts ?? 0) + 1;
    if (attempts >= PASSCODE_MAX_ATTEMPTS) {
      await this.merchantUserModel.updateOne(
        { _id: staff._id },
        {
          $unset: { transaction_pin: 1 },
          $set: { transaction_pin_attempts: 0 },
        },
      );
      throw new AuthException(
        'Too many incorrect passcodes. Set a new passcode in Settings to continue.',
        ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      );
    }
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      { $set: { transaction_pin_attempts: attempts } },
    );
    throw new AuthException(
      `Incorrect passcode. ${PASSCODE_MAX_ATTEMPTS - attempts} ${PASSCODE_MAX_ATTEMPTS - attempts === 1 ? 'attempt' : 'attempts'} left.`,
      ErrorCodes.INVALID_CREDENTIALS,
    );
  }

  // ─── View mappers ─────────────────────────────────────────────────────────

  private toStaffMember(
    s: Pick<
      MerchantUser,
      | 'email'
      | 'firstname'
      | 'lastname'
      | 'role'
      | 'invited_at'
      | 'invite_accepted_at'
    > & {
      _id: unknown;
    },
    meId: string,
  ) {
    const id = String(s._id);
    return {
      id,
      name: `${s.firstname} ${s.lastname}`.trim(),
      email: s.email,
      role: s.role,
      // "invited" until they set a password from their invitation link.
      status: staffStatus(s),
      is_me: id === meId,
    };
  }

  /**
   * The account donors pay into. Shown in full: staff share it so people can
   * give by bank transfer. Null until SafeHaven has provisioned it.
   */
  private toCollectionView(merchant: MerchantDocument) {
    if (!merchant.account_number) return null;
    return {
      bank_name: merchant.bank,
      account_number: merchant.account_number,
      account_name: merchant.account_name ?? merchant.name,
    };
  }

  /** Never exposes the full account number to the app. */
  private toSettlementView(account: SettlementAccount | null) {
    if (!account) {
      return {
        bank_name: '',
        account_name: '',
        account_last4: '',
        verified: false,
      };
    }
    return {
      bank_name: account.bank_name,
      account_name: account.account_name,
      account_last4: account.account_number.slice(-4),
      verified: account.verified,
    };
  }
}
