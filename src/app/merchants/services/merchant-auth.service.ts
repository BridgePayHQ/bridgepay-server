import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { MailService } from '../../modules/mail/mail.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import {
  MerchantDeviceCredential,
  MerchantDeviceCredentialDocument,
} from '../schemas/merchant-device-credential.schema';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import { DEFAULT_RESET_PAGE_URL } from '../reset-page';
import { emailLink, escapeHtml } from '../email-html';

const RESET_TOKEN_TTL_MS = 30 * 60 * 1_000;
/** Wrong passwords before the account locks, and for how long. */
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1_000;

/** Sign-in, session refresh and password recovery for organisation staff. */
/** Phones per person that can sign in by biometrics; the oldest is dropped. */
const MAX_DEVICE_CREDENTIALS = 5;

@Injectable()
export class MerchantAuthService {
  private readonly logger = new Logger(MerchantAuthService.name);
  private readonly BCRYPT_ROUNDS = 10;

  constructor(
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly mailService: MailService,
    private readonly notifications: MerchantNotificationsService,
    @InjectModel(MerchantDeviceCredential.name)
    private readonly deviceCredentialModel: Model<MerchantDeviceCredentialDocument>,
  ) {}

  /**
   * Email + password sign-in. Single step: the transaction passcode guards
   * money movement (MER-23), so login itself needs no second factor.
   */
  async login(
    email: string,
    password: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const staff = await this.merchantUserModel
      .findOne({ email: email.toLowerCase() })
      .select('+password +failed_login_attempts +login_locked_until');

    // Same message whether the email or the password is wrong.
    if (!staff) {
      throw new AuthException(
        'Incorrect email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    // Per-account lockout: the per-IP throttle alone doesn't stop a
    // password attack spread across addresses.
    if (staff.login_locked_until && staff.login_locked_until > new Date()) {
      const minutes = Math.max(
        1,
        Math.ceil((staff.login_locked_until.getTime() - Date.now()) / 60_000),
      );
      throw new AuthException(
        `Too many failed sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
        ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      );
    }

    if (!(await bcrypt.compare(password, staff.password))) {
      const attempts = (staff.failed_login_attempts ?? 0) + 1;
      const locking = attempts >= LOGIN_MAX_ATTEMPTS;
      await this.merchantUserModel.updateOne(
        { _id: staff._id },
        locking
          ? {
              $set: {
                failed_login_attempts: 0,
                login_locked_until: new Date(Date.now() + LOGIN_LOCK_MS),
              },
            }
          : { $set: { failed_login_attempts: attempts } },
      );
      if (locking) {
        this.logger.warn(
          `Merchant staff ${staff.email} locked out after ${attempts} failed sign-ins`,
        );
        this.notifications.notify({
          merchantId: staff.merchant_id,
          staffId: staff._id.toString(),
          type: MerchantNotificationType.SECURITY,
          title: 'Sign-in locked',
          message: `Your account was locked for ${LOGIN_LOCK_MS / 60_000} minutes after ${LOGIN_MAX_ATTEMPTS} wrong passwords${ipAddress ? ` (from ${ipAddress})` : ''}. If this wasn’t you, reset your password.`,
        });
        throw new AuthException(
          `Too many failed sign-in attempts. Try again in ${LOGIN_LOCK_MS / 60_000} minutes.`,
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      throw new AuthException(
        'Incorrect email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }
    this.assertStaffCanSignIn(staff);

    const merchant = await this.merchantModel.findById(staff.merchant_id);
    if (!merchant) {
      throw new AuthException(
        'Organisation not found',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }
    if (
      merchant.status === MerchantStatus.SUSPENDED ||
      merchant.status === MerchantStatus.DEACTIVATED
    ) {
      throw new AuthException(
        'This organisation’s account is not active. Please contact support.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    return this.issueSession(staff, merchant, ipAddress, userAgent);
  }

  /**
   * A new signed-in session for a staff member who has proved who they
   * are (password, or a device credential): access token, refresh token,
   * last sign-in, and a security notice from a new address.
   */
  private async issueSession(
    staff: MerchantUserDocument,
    merchant: MerchantDocument,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const staffId = staff._id.toString();
    const sessionId = await this.sessionService.createSession(
      staffId,
      ipAddress || 'Unknown',
      userAgent || 'Unknown',
    );

    const isNewIp =
      Boolean(ipAddress) && !staff.ip_addresses.includes(ipAddress!);
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      {
        $set: { last_login: new Date(), failed_login_attempts: 0 },
        $unset: { login_locked_until: 1 },
        ...(isNewIp ? { $addToSet: { ip_addresses: ipAddress } } : {}),
      },
    );

    const accessToken = this.jwtService.sign({
      sub: staffId,
      email: staff.email,
      roles: [UserRole.MERCHANT],
      sid: sessionId,
    });
    await this.refreshTokenService.revokeAllForSession(sessionId);
    const refreshToken = await this.refreshTokenService.createRefreshToken(
      staffId,
      sessionId,
    );

    this.logger.log(
      `Merchant staff ${staff.email} signed in${isNewIp ? ' from a new IP' : ''}`,
    );
    if (isNewIp && staff.ip_addresses.length > 0) {
      this.notifications.notify({
        merchantId: staff.merchant_id,
        staffId,
        type: MerchantNotificationType.SECURITY,
        title: 'New device sign-in',
        message: `Your account was signed in from a new device or location (${ipAddress}). If this wasn’t you, change your password now.`,
      });
    }

    return {
      accessToken,
      refreshToken,
      user: {
        id: staffId,
        email: staff.email,
        firstname: staff.firstname,
        lastname: staff.lastname,
        role: staff.role,
      },
      merchant: {
        id: merchant._id.toString(),
        name: merchant.name,
        status: merchant.status,
        type: merchant.type,
      },
    };
  }

  // ─── Fingerprint / Face ID sign-in (device credential) ────────────────────

  /**
   * Turns on biometric sign-in for the phone the staff member just signed
   * in on. Returns the secret once; the phone keeps it behind its own
   * biometric check. At most MAX_DEVICE_CREDENTIALS phones per person.
   */
  async enableDeviceCredential(staffId: string, deviceName?: string | null) {
    const staff = await this.merchantUserModel.findById(staffId);
    if (!staff) {
      throw new AuthException(
        'Account not found',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }
    this.assertStaffCanSignIn(staff);

    const active = await this.deviceCredentialModel
      .find({ staff_id: staffId, revoked_at: null })
      .sort({ created_at: 1 })
      .select('_id')
      .lean();
    const excess = active.length - (MAX_DEVICE_CREDENTIALS - 1);
    if (excess > 0) {
      await this.deviceCredentialModel.updateMany(
        { _id: { $in: active.slice(0, excess).map((c) => c._id) } },
        {
          $set: {
            revoked_at: new Date(),
            revoke_reason: 'replaced by a newer phone',
          },
        },
      );
    }

    const secret = randomBytes(32).toString('hex');
    const credential = await this.deviceCredentialModel.create({
      staff_id: staffId,
      merchant_id: staff.merchant_id,
      secret_hash: this.hashToken(secret),
      device_name: deviceName?.slice(0, 80) ?? null,
    });
    this.notifications.notify({
      merchantId: staff.merchant_id,
      staffId,
      type: MerchantNotificationType.SECURITY,
      title: 'Biometric sign-in turned on',
      message: `You can now sign in with your fingerprint or face on ${deviceName ? deviceName : 'a new phone'}. If this wasn’t you, change your password now.`,
    });
    return { credential_id: credential._id.toString(), secret };
  }

  /**
   * Signs in with a device credential. A wrong secret switches the
   * credential off at once (someone has the id but not the phone); a right
   * one is replaced, so each secret works once.
   */
  async signInWithDeviceCredential(
    credentialId: string,
    secret: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const refused = () =>
      new AuthException(
        'Biometric sign-in is no longer set up on this phone. Sign in with your password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    if (!Types.ObjectId.isValid(credentialId)) throw refused();
    const credential = await this.deviceCredentialModel
      .findOne({ _id: credentialId, revoked_at: null })
      .select('+secret_hash');
    if (!credential) throw refused();

    const given = Buffer.from(this.hashToken(secret), 'hex');
    const expected = Buffer.from(credential.secret_hash, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.deviceCredentialModel.updateOne(
        { _id: credential._id },
        { $set: { revoked_at: new Date(), revoke_reason: 'wrong secret' } },
      );
      this.logger.warn(
        `Device credential ${credentialId} for staff ${credential.staff_id} used with a wrong secret; switched off`,
      );
      throw refused();
    }

    const staff = await this.merchantUserModel.findById(credential.staff_id);
    if (!staff) throw refused();
    this.assertStaffCanSignIn(staff);
    const merchant = await this.merchantModel.findById(staff.merchant_id);
    if (
      !merchant ||
      merchant.status === MerchantStatus.SUSPENDED ||
      merchant.status === MerchantStatus.DEACTIVATED
    ) {
      throw new AuthException(
        'This organisation’s account is not active. Please contact support.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    const nextSecret = randomBytes(32).toString('hex');
    await this.deviceCredentialModel.updateOne(
      { _id: credential._id },
      {
        $set: {
          secret_hash: this.hashToken(nextSecret),
          last_used_at: new Date(),
        },
      },
    );
    const session = await this.issueSession(
      staff,
      merchant,
      ipAddress,
      userAgent,
    );
    return {
      ...session,
      biometric: { credential_id: credentialId, secret: nextSecret },
    };
  }

  /**
   * "Not you?" on the sign-in screen: this phone stops signing in by
   * biometrics. Needs the phone's current secret (see the user app's
   * AuthService.disableDeviceCredential); a wrong one changes nothing.
   */
  async disableDeviceCredential(credentialId: string, secret: string): Promise<void> {
    if (!Types.ObjectId.isValid(credentialId)) return;
    const credential = await this.deviceCredentialModel
      .findOne({ _id: credentialId, revoked_at: null })
      .select('+secret_hash');
    if (!credential) return;
    const given = Buffer.from(this.hashToken(secret), 'hex');
    const expected = Buffer.from(credential.secret_hash, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return;
    await this.deviceCredentialModel.updateOne(
      { _id: credential._id, revoked_at: null },
      {
        $set: {
          revoked_at: new Date(),
          revoke_reason: 'turned off on the phone',
        },
      },
    );
  }

  /** Every phone of this person stops signing in by biometrics. */
  async revokeDeviceCredentials(
    staffId: string,
    reason: string,
  ): Promise<void> {
    await this.deviceCredentialModel.updateMany(
      { staff_id: staffId, revoked_at: null },
      { $set: { revoked_at: new Date(), revoke_reason: reason } },
    );
  }

  /** Rotate the refresh token and issue a new access token. */
  async refreshToken(
    rawToken: string,
  ): Promise<{ accessToken: string; newRefreshToken: string }> {
    const { newRawToken, userId, sessionId } =
      await this.refreshTokenService.rotateRefreshToken(rawToken);

    const staff = await this.merchantUserModel.findById(userId);
    if (!staff) {
      throw new AuthException(
        'Account not found',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }
    this.assertStaffCanSignIn(staff);

    const accessToken = this.jwtService.sign({
      sub: staff._id.toString(),
      email: staff.email,
      roles: [UserRole.MERCHANT],
      sid: sessionId,
    });
    return { accessToken, newRefreshToken: newRawToken };
  }

  async logout(rawToken: string): Promise<void> {
    await this.refreshTokenService.revokeRefreshToken(rawToken);
  }

  // ─── Password reset (emailed link) ────────────────────────────────────────

  /**
   * Emails a single-use reset link. Always resolves, so the response can't
   * reveal whether an email is registered.
   */
  async initiatePasswordReset(email: string): Promise<void> {
    const staff = await this.merchantUserModel.findOne({
      email: email.toLowerCase(),
    });
    if (!staff) {
      this.logger.warn(
        `Password reset requested for unknown merchant email: ${email}`,
      );
      return;
    }

    const token = randomBytes(32).toString('hex');
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      {
        $set: {
          password_reset_token_hash: this.hashToken(token),
          password_reset_expires_at: new Date(Date.now() + RESET_TOKEN_TTL_MS),
        },
      },
    );

    // An https page, not the app's own link: email apps won't open
    // bridgepaymerchant:// links. The page hands the token to the app or
    // sets the password itself (public/reset-password.html).
    const link = `${this.configService.get<string>('MERCHANT_RESET_PAGE_URL', DEFAULT_RESET_PAGE_URL)}?token=${token}`;
    const env = this.configService.get<string>('NODE_ENV');
    if (env === 'development' || env === 'staging') {
      this.logger.log(
        `[DEV MODE] Skipping reset email for ${staff.email}. Link: ${link}`,
      );
      return;
    }

    await this.mailService.sendMail({
      from: this.senderAddress(),
      to: staff.email,
      subject: 'Reset your BridgePay password',
      text: `Hi ${staff.firstname},\n\nWe received a request to reset the password for your BridgePay Business account. Open this link within 30 minutes to choose a new password:\n\n${link}\n\nIf you didn’t ask for this, you can ignore this email. Your password won’t change.`,
      html: `<p>Hi ${escapeHtml(staff.firstname)},</p><p>We received a request to reset the password for your BridgePay Business account. Open this link within 30 minutes to choose a new password:</p>${emailLink(link, 'Reset password')}<p>If you didn’t ask for this, you can ignore this email. Your password won’t change.</p>`,
    });
    this.logger.log(
      `Password reset link sent to merchant staff ${staff.email}`,
    );
  }

  /** Consumes the link token, sets the new password and signs every device out. */
  async resetPassword(token: string, password: string): Promise<void> {
    const staff = await this.merchantUserModel
      .findOne({ password_reset_token_hash: this.hashToken(token) })
      .select('+password_reset_token_hash +password_reset_expires_at');
    const acceptingInvite = Boolean(
      staff?.invited_at && !staff.invite_accepted_at,
    );

    if (
      !staff ||
      !staff.password_reset_expires_at ||
      staff.password_reset_expires_at < new Date()
    ) {
      throw new AuthException(
        'This reset link is invalid or has expired. Please request a new one.',
        ErrorCodes.TOKEN_EXPIRED,
      );
    }

    const hashedPassword = await bcrypt.hash(password, this.BCRYPT_ROUNDS);
    await this.merchantUserModel.updateOne(
      { _id: staff._id },
      {
        $set: {
          password: hashedPassword,
          ...(acceptingInvite && { invite_accepted_at: new Date() }),
        },
        $unset: { password_reset_token_hash: 1, password_reset_expires_at: 1 },
      },
    );

    // A reset usually means the old password leaked: end every session.
    const staffId = staff._id.toString();
    await Promise.all([
      this.refreshTokenService.revokeAllForUser(staffId),
      this.sessionService.revokeAllSessionsForUser(staffId),
      this.revokeDeviceCredentials(staffId, 'password reset'),
    ]);

    if (acceptingInvite) {
      this.notifications.notify({
        merchantId: staff.merchant_id,
        type: MerchantNotificationType.ACCOUNT,
        title: 'New team member',
        message: `${staff.firstname} ${staff.lastname} accepted their invitation and can now sign in.`,
      });
      this.logger.log(
        `Merchant staff ${staff.email} accepted their invitation`,
      );
      return;
    }
    this.logger.log(`Password reset for merchant staff ${staff.email}`);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private assertStaffCanSignIn(staff: MerchantUserDocument): void {
    if (staff.is_deactivated || staff.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (staff.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
  }

  private hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  private senderAddress(): string {
    const name =
      this.configService.get<string>('RESEND_SENDER_NAME') ?? 'BridgePay';
    const email =
      this.configService.get<string>('RESEND_SENDER_EMAIL') ??
      this.configService.get<string>('MAIL_FROM', 'no-reply@bridgepay.com.ng');
    return `${name} <${email}>`;
  }
}
