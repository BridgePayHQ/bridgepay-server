import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import * as moment from 'moment';
import { User, UserDocument } from '../schemas/user.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { NextOfKin, NextOfKinDocument } from '@common/schemas/next-of-kin.schema';
import { StorageService } from '@common/storage/storage.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import { IdentityDuplicatesService } from '../../identity-duplicates/identity-duplicates.service';

/**
 * Second phase of user-initiated account deletion (see UsersService.deactivateAccount).
 *
 * Finds accounts whose grace period has elapsed and anonymises them in place.
 * The document is kept (not removed) so that transactions, ledger entries and
 * audit logs that reference `user_id` stay consistent and the statutory
 * record-keeping obligation is met. Everything that identifies the person is
 * scrubbed; the original email/username are released so they can register again.
 *
 * Approved KYC documents are intentionally NOT deleted here — they are part of
 * the AML/KYC record that must be retained for the regulatory period.
 */
@Injectable()
export class AccountPurgeService {
  private readonly logger = new Logger(AccountPurgeService.name);

  /** Cap per run so a backlog can't hold the event loop; the next run picks up the rest. */
  static readonly BATCH_SIZE = 100;

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Address.name) private readonly addressModel: Model<AddressDocument>,
    @InjectModel(NextOfKin.name) private readonly nokModel: Model<NextOfKinDocument>,
    private readonly storageService: StorageService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly sessionService: SessionService,
    private readonly identityDuplicates: IdentityDuplicatesService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async handleScheduledPurges(): Promise<void> {
    const now = moment.utc().toDate();

    const due = await this.userModel
      .find({
        is_deactivated: true,
        purged_at: null,
        deletion_scheduled_for: { $ne: null, $lte: now },
      })
      .select('_id address_id next_of_kin_id profilePicture identity_number')
      .limit(AccountPurgeService.BATCH_SIZE)
      .lean();

    if (due.length === 0) return;

    this.logger.log(`Purging ${due.length} account(s) whose deletion grace period has elapsed`);

    for (const user of due) {
      const userId = user._id.toString();
      try {
        await this.purgeUser(userId, user);
      } catch (error) {
        // One bad record must not block the rest of the batch; it stays
        // un-purged and is retried on the next run.
        const msg = error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(`Failed to purge user ${userId}: ${msg}`);
      }
    }
  }

  /**
   * Anonymise a single user. Idempotent: re-running on an already purged
   * record is a no-op because the query is guarded on `purged_at: null`.
   */
  async purgeUser(
    userId: string,
    user: Pick<User, 'address_id' | 'next_of_kin_id' | 'profilePicture'> &
      Partial<Pick<User, 'identity_number'>>,
  ): Promise<boolean> {
    const purgedAt = moment.utc().toDate();
    const tombstoneEmail = `deleted+${userId}@deleted.bridgepay.invalid`;

    // Nobody should ever be able to log in as this record again, even if a
    // flag is flipped by mistake: replace the password with an unguessable hash.
    const scrambledPassword = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

    const result = await this.userModel.updateOne(
      { _id: userId, purged_at: null },
      {
        $set: {
          email: tombstoneEmail,
          password: scrambledPassword,
          firstname: 'Deleted',
          lastname: 'User',
          middlename: null,
          dob: null,
          gender: null,
          phone: null,
          address_id: null,
          next_of_kin_id: null,
          profilePicture: null,
          fcmTokens: [],
          ip_addresses: [],
          transaction_pin: null,
          totp_secret: null,
          totp_enabled: false,
          totp_backup_codes: [],
          totp_verified_at: null,
          login_otp: null,
          security_otp: null,
          notification_preferences: {
            mobile_push_enabled: false,
            push_enabled: false,
            email_enabled: false,
            product_updates: false,
            transaction_alerts: false,
          },
          is_deactivated: true,
          purged_at: purgedAt,
        },
        // Sparse-unique fields are unset rather than nulled so the index frees them.
        $unset: { username: 1, referral_code: 1 },
      },
    );

    if (result.matchedCount === 0) return false;

    // The BVN/NIN stays on the record for AML, but a purged account no longer
    // blocks a new sign-up with it.
    await this.identityDuplicates.forget('personal', user.identity_number);

    // Belt-and-braces: deactivateAccount already revoked these, but a session
    // created between then and now (e.g. by a support restore that was later
    // reversed) would otherwise survive.
    await Promise.all([
      this.refreshTokenService.revokeAllForUser(userId),
      this.sessionService.revokeAllSessionsForUser(userId),
    ]);

    // Linked PII documents.
    if (user.address_id) {
      await this.addressModel.deleteOne({ _id: user.address_id });
    }
    if (user.next_of_kin_id) {
      const nok = await this.nokModel.findById(user.next_of_kin_id).select('address_id').lean();
      if (nok?.address_id) {
        await this.addressModel.deleteOne({ _id: nok.address_id });
      }
      await this.nokModel.deleteOne({ _id: user.next_of_kin_id });
    }
    // Any next-of-kin rows that reference the user but were never linked back.
    await this.nokModel.deleteMany({ user_id: userId });

    // Profile picture object in S3. StorageService.deleteFile logs and swallows
    // provider errors, so an S3 hiccup never blocks the purge.
    const pictureKey: unknown = user.profilePicture?.key;
    if (typeof pictureKey === 'string' && pictureKey.length > 0) {
      await this.storageService.deleteFile(pictureKey);
    }

    this.logger.log(`Purged user ${userId}`);
    return true;
  }
}
