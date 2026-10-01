import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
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
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';

const RESET_TOKEN_TTL_MS = 30 * 60 * 1_000;
/** Wrong passwords before the account locks, and for how long. */
const LOGIN_MAX_ATTEMPTS = 5;
const LOGIN_LOCK_MS = 15 * 60 * 1_000;

/** Sign-in, session refresh and password recovery for organisation staff. */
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

    const link = `${this.configService.get<string>('MERCHANT_APP_RESET_URL', 'bridgepaymerchant://reset-password')}?token=${token}`;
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
      text: `Hi ${staff.firstname},\n\nWe received a request to reset the password for your BridgePay merchant account. Open this link on your phone within 30 minutes to choose a new password:\n\n${link}\n\nIf you didn’t ask for this, you can ignore this email — your password won’t change.`,
      html: `<p>Hi ${staff.firstname},</p><p>We received a request to reset the password for your BridgePay merchant account. Open this link on your phone within 30 minutes to choose a new password:</p><p><a href="${link}">Reset password</a></p><p>If you didn’t ask for this, you can ignore this email — your password won’t change.</p>`,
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
