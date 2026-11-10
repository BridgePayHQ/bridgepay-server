import * as moment from 'moment';
import { feeKoboExpr, koboToNaira, nairaToKobo } from '@common/utils/money.util';
// import { Convert } from 'easy-currencies';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { OtpService } from '../../auth/services/otp.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model, FilterQuery, isValidObjectId } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { User, UserDocument } from '../schemas/user.schema';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { NotificationService } from '../../notifications/notification.service';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { StorageService } from '@common/storage/storage.service';
import { loadExpoServerSdk } from '@common/utils/load-expo-sdk';
import { TransactionFiltersDto, TransactionCategory } from '../dtos/transactions-filter.dto';
import { UpdateAddressDto } from '../dtos/address.dto';
import { UpdateProfileDto } from '../dtos/users.dto';
import { UpdateNotificationPreferencesDto } from '../dtos/update-notification-preferences.dto';
import { NotificationPreferences } from '../schemas/user.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { SafeHavenAuditLogService, SafeHavenOperationType } from '../../audit/safehaven-audit-log.service';
import { SettingsService } from '../../master/settings/services/settings.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import { ConfigService } from '@nestjs/config';

/** Days a user-deleted account stays recoverable before AccountPurgeService anonymises it. */
export const DEFAULT_ACCOUNT_DELETION_GRACE_DAYS = 30;

export type UserWithAddress = Partial<User> & { address?: Partial<Address> | null };

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: PaginateModel<TransactionDocument>,
    @InjectModel(Address.name)
    private readonly addressModel: Model<AddressDocument>,
    private readonly otpService: OtpService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly eventEmitter: EventEmitter2,
    private readonly settingsService: SettingsService,
    private readonly storageService: StorageService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly sessionService: SessionService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Fetches data for the dashboard.
   *
   * Balance is sourced live from SafeHaven when a safehaven_id is stored on
   * the account record. Falls back to the internal wallet ledger if SafeHaven
   * is unreachable or the account has no safehaven_id yet.
   */
  async getDashboardData(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const [wallet, account] = await Promise.all([
      this.walletModel.findOne({ user_id: userId, currency_code: 'NGN' }),
      this.accountModel.findOne({ user_id: userId }),
    ]);

    let nairaBalance = wallet ? koboToNaira(wallet.balance) : 0;
    let accountStatus: string | null = null;
    let canDebit: boolean | null = null;
    let canCredit: boolean | null = null;

    if (account?.safehaven_id) {
      try {
        const liveAccount = await this.safeHavenService
          .accounts()
          .getAccount(account.safehaven_id);

        this.safeHavenAuditLog.log({
          user_id: userId,
          operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
          request_payload: { accountId: account.safehaven_id },
          raw_response: liveAccount as unknown as Record<string, unknown>,
          outcome: 'success',
          reference: account.safehaven_id,
        });

        accountStatus = liveAccount.status ?? null;
        canDebit = liveAccount.canDebit ?? null;
        canCredit = liveAccount.canCredit ?? null;

        // SafeHaven's accountBalance is the authoritative balance — it reflects
        // every credit and debit that has settled, including NIP fees. We always
        // display this value. If it is higher than the internal wallet (e.g. a
        // missed credit webhook), we silently sync the wallet upward so that
        // subsequent transfer checks pass. We never sync downward here; debits
        // are handled by the account.debit webhook.
        const shBalanceNaira = liveAccount.accountBalance ?? nairaBalance;
        const shBalanceKobo = nairaToKobo(shBalanceNaira);
        nairaBalance = shBalanceNaira;

        if (wallet && shBalanceKobo > wallet.balance) {
          this.walletModel
            .findOneAndUpdate(
              { _id: wallet._id },
              { $set: { balance: shBalanceKobo } },
            )
            .exec()
            .catch((err: unknown) =>
              this.logger.warn(
                `Silent wallet sync failed for user ${userId}: ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
        }
      } catch (err) {
        this.safeHavenAuditLog.log({
          user_id: userId,
          operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
          request_payload: { accountId: account.safehaven_id },
          outcome: 'failed',
          error_message: err instanceof Error ? err.message : String(err),
          reference: account.safehaven_id,
        });
        this.logger.warn(
          `Failed to fetch SafeHaven account for user ${userId}: ${String(err)}`,
        );
      }
    }

    // const EXCHANGE_RATE = 1500;
    // const usdEquivalent = parseFloat((nairaBalance / EXCHANGE_RATE).toFixed(2));

    // const converted = await Convert(nairaBalance).from("NGN").to("USD");
    // usdEquivalent = parseFloat(converted.toFixed(2));

    let usdEquivalent = 0;
    try {
      const ratesSetting = await this.settingsService.getManualRates();
      const usdRate: number = Number(ratesSetting?.value?.USD) || 1500;
      usdEquivalent = parseFloat((nairaBalance / usdRate).toFixed(2));
    } catch (err) {
      this.logger.error(`Failed to fetch manual rate for conversion: ${err instanceof Error ? err.message : String(err)}`);
      const EXCHANGE_RATE = 1500; // fallback rate
      usdEquivalent = parseFloat((nairaBalance / EXCHANGE_RATE).toFixed(2));
    }

    return {
      user: {
        username: user.username || null,
        firstname: user.firstname,
        lastname: user.lastname,
      },
      naira_balance: nairaBalance,
      usd_equivalent: usdEquivalent,
      lock_balance: 0,
      account: account
        ? {
            account_number: account.account_number,
            account_name: account.name,
            bank_name: account.bank,
            status: accountStatus,
            can_debit: canDebit,
            can_credit: canCredit,
          }
        : null,
    };
  }

  /**
   * Fetches the 10 most recent transactions for the dashboard.
   * No pagination or filtering.
   */
  async getRecentTransactions(userId: string) {
    return this.transactionModel
      .find({ user_id: userId })
      .sort({ created_at: -1 })
      .limit(10);
  }

  /**
   * Fetches paginated transactions with optional filters.
   */
  async getFilteredTransactions(
    userId: string,
    filters: TransactionFiltersDto,
  ) {
    const { page, limit, sort } = filters;

    const query: FilterQuery<TransactionDocument> = { user_id: userId };

    if (filters.category) {
      if (filters.category === TransactionCategory.BANK_TRANSFER) {
        query.type = { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] };
      } else if (filters.category === TransactionCategory.PAYMENT_REQUEST) {
        query.type = TransactionType.PAYMENT_REQUEST;
      }
    } else if (filters.type) {
      query.type = filters.type;
    }

    if (filters.currency) {
      query.currency_code = filters.currency;
    }

    if (filters.status) {
      query.status = filters.status;
    }

    if (filters.from || filters.to) {
      const dateFilter: { $gte?: Date; $lte?: Date } = {};
      if (filters.from) {
        dateFilter.$gte = new Date(filters.from);
      }
      if (filters.to) {
        // Set to end of day if only date is provided
        const toDate = new Date(filters.to);
        toDate.setHours(23, 59, 59, 999);
        dateFilter.$lte = toDate;
      }
      query.created_at = dateFilter;
    }

    const options = {
      page: page || 1,
      limit: limit || 20,
      sort: { [sort || 'created_at']: -1 },
    };

    const result = await this.transactionModel.paginate(query, options);

    const metrics = await this.getTransactionsMetrics(userId, filters);

    return {
      transactions: result.docs,
      metrics,
      meta: {
        totalDocs: result.totalDocs,
        limit: result.limit,
        totalPages: result.totalPages,
        page: result.page,
        pagingCounter: result.pagingCounter,
        hasPrevPage: result.hasPrevPage,
        hasNextPage: result.hasNextPage,
        prevPage: result.prevPage,
        nextPage: result.nextPage,
      },
    };
  }

  /**
   * Calculates total inflow and outflow for a user based on filters.
   */
  async getTransactionsMetrics(userId: string, filters: TransactionFiltersDto) {
    const query: FilterQuery<TransactionDocument> = { 
      user_id: userId,
      status: 'completed', // Only count successful transactions
    };

    if (filters.category) {
      if (filters.category === TransactionCategory.BANK_TRANSFER) {
        query.type = { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] };
      } else if (filters.category === TransactionCategory.PAYMENT_REQUEST) {
        query.type = TransactionType.PAYMENT_REQUEST;
      }
    }

    if (filters.from || filters.to) {
      const dateFilter: { $gte?: Date; $lte?: Date } = {};
      if (filters.from) dateFilter.$gte = new Date(filters.from);
      if (filters.to) {
        const toDate = new Date(filters.to);
        toDate.setHours(23, 59, 59, 999);
        dateFilter.$lte = toDate;
      }
      query.created_at = dateFilter;
    }

    const aggregation = await this.transactionModel.aggregate<{
      _id: string;
      total: number;
    }>([
      { $match: query },
      {
        $group: {
          _id: '$mode',
          total: {
            $sum: {
              // Both operands in kobo (fee was previously added in naira,
              // undercounting fees 100x after the / 100 below).
              $add: ['$amount', feeKoboExpr('total_bridgepay')],
            },
          },
        },
      },
    ]);

    const inflow = aggregation.find((a) => a._id === 'CREDIT')?.total || 0;
    const outflow = aggregation.find((a) => a._id === 'DEBIT')?.total || 0;

    return {
      total_inflow: koboToNaira(inflow),
      total_outflow: koboToNaira(outflow),
    };
  }

  /**
   * Fetches a single transaction by ID.
   * Ensures the transaction belongs to the requesting user.
   */
  async getTransactionById(userId: string, transactionId: string): Promise<TransactionDocument> {
    const transaction = await this.transactionModel.findOne({
      _id: transactionId,
      user_id: userId,
    });

    if (!transaction) {
      throw new NotFoundException('Transaction not found');
    }

    return transaction;
  }

  /**
   * Updates the user's username.
   */
  async setUsername(userId: string, username: string): Promise<UserDocument> {
    const cleanUsername = username.toLowerCase().replace(/^@/, '').trim();

    // Check if the username is already taken
    const existingUser = await this.userModel.findOne({
      username: cleanUsername,
    });
    if (existingUser) {
      if (existingUser.id === userId) {
        return existingUser; // Already set to this
      }
      throw new ConflictException('Username is already taken');
    }

    const user = await this.userModel.findOneAndUpdate(
      { _id: userId },
      { username: cleanUsername },
      { new: true },
    );

    if (!user) {
      throw new NotFoundException('User not found');
    }

    this.logger.log(`Username updated for user ${userId} to ${cleanUsername}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'Username Updated',
      message: `Your username has been set to @${cleanUsername}.`,
    });

    return user.toObject();
  }

  /**
   * Finds a user by various identifiers: id, email, username, or account number.
   * Identifier with '@' prefix is treated as a username.
   */
  async findByIdentifier(identifier: string): Promise<UserDocument | null> {
    let cleanIdentifier = identifier.trim();

    // 1. Try finding by ID, email, or username directly
    const isProbablyUsername = cleanIdentifier.startsWith('@');
    if (isProbablyUsername) {
      cleanIdentifier = cleanIdentifier.substring(1).toLowerCase();
      return this.userModel.findOne({ username: cleanIdentifier });
    }

    const conditions: object[] = [
      { email: cleanIdentifier.toLowerCase() },
      { username: cleanIdentifier.toLowerCase() },
    ];
    if (isValidObjectId(cleanIdentifier)) {
      conditions.push({ _id: cleanIdentifier });
    }

    const user = await this.userModel.findOne({ $or: conditions });

    if (user) return user;

    // 2. Try finding by account number in the Account collection
    const account = await this.accountModel.findOne({
      account_number: cleanIdentifier,
    });

    if (account) {
      return this.userModel.findById(account.user_id);
    }

    return null;
  }

  /**
   * Sets the user's transaction PIN.
   */
  async createPin(userId: string, pin: string): Promise<void> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const hashedPin = await bcrypt.hash(pin, 10);
    await this.userModel.updateOne(
      { _id: userId },
      { transaction_pin: hashedPin },
    );

    this.logger.log(`Transaction PIN created for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Transaction PIN Created',
      message: 'Your transaction PIN has been set successfully. Use it to authorize transfers.',
    });
  }

  /**
   * Changes the user's transaction PIN.
   */
  async changePin(
    userId: string,
    oldPin: string,
    newPin: string,
  ): Promise<void> {
    const user = await this.userModel
      .findById(userId)
      .select('+transaction_pin');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.transaction_pin) {
      throw new ConflictException('Transaction PIN is not set');
    }

    const isMatch = await bcrypt.compare(oldPin, user.transaction_pin);
    if (!isMatch) {
      throw new AuthException(
        'Incorrect old PIN.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const hashedPin = await bcrypt.hash(newPin, 10);
    await this.userModel.updateOne(
      { _id: userId },
      { transaction_pin: hashedPin },
    );

    this.logger.log(`Transaction PIN changed for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Transaction PIN Changed',
      message: 'Your transaction PIN has been successfully changed. If you did not make this change, contact support immediately.',
    });
  }

  /**
   * Initiates PIN reset by sending an OTP to the user's email.
   */
  async initiatePinReset(userId: string): Promise<void> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.userModel.updateOne(
      { _id: userId },
      {
        security_otp: otp,
        security_otp_expires_at: expiresAt,
      },
    );

    await this.otpService.sendEmailVerification(user.email, otp);
    this.logger.log(`PIN reset OTP sent to ${user.email}`);
  }

  /**
   * Resets transaction PIN using OTP.
   */
  async resetPin(userId: string, otp: string, newPin: string): Promise<void> {
    const user = await this.userModel
      .findById(userId)
      .select('+security_otp +security_otp_expires_at');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.security_otp || user.security_otp !== otp) {
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(user.security_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const hashedPin = await bcrypt.hash(newPin, 10);
    await (this.userModel).updateOne(
      { _id: userId },
      {
        transaction_pin: hashedPin,
        $unset: { security_otp: 1, security_otp_expires_at: 1 },
      },
    );

    this.logger.log(`Transaction PIN reset successful for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Transaction PIN Reset',
      message: 'Your transaction PIN has been successfully reset.',
    });
  }

  /**
   * Updates the user's address in the shared addresses collection.
   */
  async updateAddress(
    userId: string,
    addressDto: UpdateAddressDto,
  ): Promise<object> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    let address: AddressDocument | null = null;

    if (user.address_id) {
      address = await this.addressModel.findByIdAndUpdate(
        user.address_id,
        { $set: { ...addressDto, country: addressDto.country ?? 'Nigeria' } },
        { new: true },
      );
    }

    if (!address) {
      address = await this.addressModel.create({
        ...addressDto,
        country: addressDto.country ?? 'Nigeria',
      });
      await this.userModel.updateOne(
        { _id: userId },
        { address_id: address._id.toString() },
      );
    }

    this.logger.log(`Address updated for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'Address Updated',
      message: 'Your address has been successfully updated.',
    });

    this.eventEmitter.emit('user.address.updated', { userId });

    return address.toObject();
  }

  /**
   * Fetches full user profile data for settings.
   */
  async getProfile(userId: string) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new NotFoundException('User not found');
    }

    const address = user.address_id
      ? await this.addressModel.findById(user.address_id)
      : null;

    const profilePicture = await this.resolveProfilePictureUrl(user.profilePicture);

    return {
      id: user._id.toString(),
      email: user.email,
      username: user.username || null,
      firstname: user.firstname,
      middlename: user.middlename || null,
      lastname: user.lastname,
      fullname: `${user.firstname} ${user.middlename ? user.middlename + ' ' : ''}${user.lastname}`.trim().toUpperCase(),
      phone: user.phone ? `${user.phone.phone_country_code}${user.phone.phone_number}` : null,
      address: address ? address.toObject() : null,
      gender: user.gender || null,
      dob: user.dob || null,
      employment_status: user.employment_status || null,
      status: user.status,
      tier: user.tier,
      is_verified: user.is_verified,
      totp_enabled: user.totp_enabled,
      notification_preferences: user.notification_preferences,
      profilePicture,
      created_at: user.created_at,
    };
  }

  /**
   * The stored profilePicture.url is a time-limited S3 pre-signed URL
   * (AWS_S3_EXPIRES, 7 days by default). Re-sign it from the stored key on
   * every read so a picture set weeks ago doesn't 403 in the client.
   */
  private async resolveProfilePictureUrl(
    profilePicture: Record<string, any> | null | undefined,
  ): Promise<Record<string, any> | null> {
    if (!profilePicture?.key) {
      return profilePicture ?? null;
    }
    try {
      const url = await this.storageService.getFileUrl(profilePicture.key);
      return { ...profilePicture, url };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(
        `Failed to refresh profile picture URL for key ${profilePicture.key}: ${msg}`,
      );
      return profilePicture;
    }
  }

  /**
   * Fetches the user document along with their populated address document.
   */
  async getUserWithAddress(userId: string): Promise<UserWithAddress | null> {
    const user = await this.userModel.findById(userId).lean();
    if (!user) return null;

    let address: Partial<Address> | null = null;
    if (user.address_id) {
      address = await this.addressModel.findById(user.address_id).lean();
    }

    return { ...user, address } as UserWithAddress;
  }

  /**
   * Updates editable profile fields (employment_status).
   */
  async updateProfile(userId: string, dto: UpdateProfileDto): Promise<object> {
    const user = await this.userModel.findOneAndUpdate(
      { _id: userId },
      { $set: dto },
      { new: true },
    );
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.getProfile(userId);
  }

  /**
   * Updates the user's profile picture.
   */
  async updateProfilePicture(userId: string, profilePicture: Record<string, any>): Promise<object> {
    const user = await this.userModel.findOneAndUpdate(
      { _id: userId },
      { $set: { profilePicture } },
      { new: true },
    );
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return this.getProfile(userId);
  }
  async getUserTier(userId: string): Promise<number> {
    const user = await this.userModel.findById(userId);
    return user?.tier ?? 0;
  }

  async updateNotificationPreferences(
    userId: string,
    dto: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferences> {
    const update: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(dto)) {
      if (val !== undefined) {
        update[`notification_preferences.${key}`] = val as boolean;
      }
    }

    const user = await this.userModel.findOneAndUpdate(
      { _id: userId },
      { $set: update },
      { new: true },
    );

    if (!user) throw new NotFoundException('User not found');

    return user.notification_preferences;
  }

  async addFcmToken(userId: string, token: string): Promise<void> {
    const { Expo } = await loadExpoServerSdk();
    if (!Expo.isExpoPushToken(token)) {
      throw new BadRequestException('Invalid Expo push token');
    }

    // A physical installation can only belong to the currently signed-in
    // account. This also repairs stale associations left by an interrupted
    // logout before attaching the token to the new user.
    await this.userModel.updateMany(
      { _id: { $ne: userId }, fcmTokens: token },
      { $pull: { fcmTokens: token } },
    );

    const result = await this.userModel.updateOne(
      { _id: userId },
      { $addToSet: { fcmTokens: token } },
    );
    if (result.matchedCount === 0) {
      throw new NotFoundException('User not found');
    }
    this.logger.log(`FCM token registered for user ${userId}`);
  }

  async removeFcmToken(userId: string, token: string): Promise<void> {
    const result = await this.userModel.updateOne(
      { _id: userId },
      { $pull: { fcmTokens: token } },
    );
    if (result.matchedCount === 0) {
      throw new NotFoundException('User not found');
    }
    this.logger.log(`FCM token removed for user ${userId}`);
  }

  /**
   * User-initiated account deletion (App Store 5.1.1(v) / Play "Delete account").
   *
   * Two-phase: the account is deactivated immediately (sessions revoked, login
   * blocked) and scheduled for permanent anonymisation after a grace period, so
   * support can restore it if the user changes their mind. AccountPurgeService
   * performs the irreversible step. Transaction history and approved KYC
   * records are retained for the statutory period even after purge.
   */
  async deactivateAccount(userId: string): Promise<{ deletion_scheduled_for: Date }> {
    const graceDays = this.getDeletionGraceDays();
    const deletionScheduledFor = moment.utc().add(graceDays, 'days').toDate();

    const result = await this.userModel.updateOne(
      { _id: userId, purged_at: null },
      {
        is_deactivated: true,
        status: UserStatus.DEACTIVATED,
        deactivated_at: moment.utc().toDate(),
        deletion_scheduled_for: deletionScheduledFor,
      },
    );

    if (result.matchedCount === 0) {
      throw new NotFoundException('User not found');
    }

    // Deactivation must immediately kill any already-issued sessions/tokens —
    // otherwise a cached access/refresh token on a device keeps working until
    // its own TTL naturally expires, long after the account was deactivated.
    await Promise.all([
      this.refreshTokenService.revokeAllForUser(userId),
      this.sessionService.revokeAllSessionsForUser(userId),
    ]);

    this.logger.log(
      `Account deletion scheduled for user ${userId} on ${deletionScheduledFor.toISOString()} (${graceDays}d grace)`,
    );

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'Account Deletion Scheduled',
      message: `Your account has been closed and will be permanently deleted on ${moment
        .utc(deletionScheduledFor)
        .format('D MMM YYYY')}. Contact support before then if you want to restore it.`,
    });

    return { deletion_scheduled_for: deletionScheduledFor };
  }

  private getDeletionGraceDays(): number {
    const raw = this.configService.get<string>('ACCOUNT_DELETION_GRACE_DAYS');
    const parsed = raw ? Number(raw) : NaN;
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_ACCOUNT_DELETION_GRACE_DAYS;
  }
}
