import * as moment from 'moment';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { OtpService } from './otp.service';
import { TotpService } from './totp.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from './refresh-token.service';
import {
  UserDeviceCredential,
  UserDeviceCredentialDocument,
} from '../schemas/user-device-credential.schema';

/** Phones per person that can sign in by fingerprint / Face ID. */
const MAX_DEVICE_CREDENTIALS = 3;

/**
 * Handles multi-step authentication for existing accounts.
 */
@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly jwtService: JwtService,
    private readonly otpService: OtpService,
    private readonly totpService: TotpService,
    private readonly notificationService: NotificationService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    @InjectModel(UserDeviceCredential.name)
    private readonly deviceCredentialModel: Model<UserDeviceCredentialDocument>,
  ) {}

  /**
   * Step 1: Check if an identity (email or phone) exists.
   */
  async checkIdentity(identity: string): Promise<{ exists: boolean }> {
    const user = await this.findUserByIdentity(identity);
    if (!user) {
      throw new AuthException(
        'No account found with this identity.',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }

    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (user.status === UserStatus.INACTIVE) {
      throw new AuthException(
        'Your account is inactive. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    return { exists: true };
  }

  /**
   * Step 2: Authenticate with password. Returns whether user has a PIN and/or TOTP enabled.
   */
  async authenticate(identity: string, password: string): Promise<{ hasPin: boolean; hasTOTP: boolean }> {
    const user = await this.findUserByIdentity(identity, true);

    if (!user) {
      throw new AuthException(
        'Invalid email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (user.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (user.status === UserStatus.INACTIVE) {
      throw new AuthException(
        'Your account is inactive. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new AuthException(
        'Invalid email or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    return { hasPin: !!user.transaction_pin, hasTOTP: user.totp_enabled };
  }

  /**
   * Request Email OTP
   */
  async requestLoginOtp(identity: string, password: string): Promise<void> {
    const user = await this.findUserByIdentity(identity, true);
    if (!user) throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.userModel.updateOne(
      { _id: user._id },
      { login_otp: otp, login_otp_expires_at: expiresAt },
    );

    await this.notificationService.enqueueNotification({
      receiver_id: user._id.toString(),
      activity_type: NotificationActivityType.SECURITY,
      title: 'Login Verification Code',
      message: `Your verification code is ${otp}. It will expire in 5 minutes.`,
      metadata: { otp },
    });
    this.logger.log(`Login OTP requested and sent to ${user.email}`);
  }

  /**
   * Step 3: Verify PIN, OTP, TOTP code, or backup code to complete login.
   */
  async verifyLogin(
    identity: string,
    password: string,
    method: 'pin' | 'otp' | 'totp' | 'backup',
    code: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const user = await this.findUserByIdentity(identity, true, true);
    if (!user) throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);

    if (method === 'otp') {
      const isDevOrStaging = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'staging';
      const isBypass = isDevOrStaging && code === '123456';

      if (!isBypass && (!user.login_otp || user.login_otp !== code)) {
        const attempts = (user.login_otp_attempts ?? 0) + 1;
        if (attempts >= 5) {
          await this.userModel.updateOne(
            { _id: user._id },
            { $unset: { login_otp: 1, login_otp_expires_at: 1 }, $set: { login_otp_attempts: 0 } },
          );
          throw new AuthException('Too many incorrect attempts. Please request a new OTP.', ErrorCodes.OTP_ATTEMPTS_EXCEEDED);
        }
        await this.userModel.updateOne({ _id: user._id }, { $set: { login_otp_attempts: attempts } });
        throw new AuthException('Invalid verification code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      if (!isBypass && this.otpService.isExpired(user.login_otp_expires_at!)) {
        throw new AuthException('Verification code has expired. Please request a new one.', ErrorCodes.TOKEN_EXPIRED);
      }

      await this.userModel.updateOne(
        { _id: user._id },
        {
          $unset: { login_otp: 1, login_otp_expires_at: 1 },
          $set: { last_login: moment.utc().toDate(), login_otp_attempts: 0 },
        },
      );
    } else if (method === 'pin') {
      if (!user.transaction_pin) {
        throw new AuthException('Transaction PIN is not set up.', ErrorCodes.VALIDATION_ERROR);
      }

      await verifyTransactionPin(this.userModel, user._id, user.transaction_pin, code);

      await this.userModel.updateOne({ _id: user._id }, { $set: { last_login: moment.utc().toDate() } });
    } else if (method === 'totp') {
      if (!user.totp_enabled || !user.totp_secret) {
        throw new AuthException('Authenticator app is not configured.', ErrorCodes.VALIDATION_ERROR);
      }

      const isValid = this.totpService.verifyToken(user.totp_secret, code);
      if (!isValid) {
        throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      await this.userModel.updateOne({ _id: user._id }, { $set: { last_login: moment.utc().toDate() } });
    } else if (method === 'backup') {
      if (!user.totp_enabled || !user.totp_backup_codes?.length) {
        throw new AuthException('No backup codes are available.', ErrorCodes.VALIDATION_ERROR);
      }

      const codeIndex = await this.totpService.findMatchingBackupCode(code, user.totp_backup_codes);
      if (codeIndex === -1) {
        throw new AuthException('Invalid backup code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      const newCodes = [...user.totp_backup_codes];
      newCodes.splice(codeIndex, 1);
      await this.userModel.updateOne(
        { _id: user._id },
        { $set: { last_login: moment.utc().toDate(), totp_backup_codes: newCodes } },
      );
    }

    return this.issueSession(user, method, ipAddress, userAgent);
  }

  /**
   * The common end of every successful sign-in: session record, new-IP
   * notice, access token and a refresh token for the session.
   */
  private async issueSession(
    user: UserDocument,
    method: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const sessionId = await this.sessionService.createSession(
      user._id.toString(),
      ipAddress || 'Unknown',
      userAgent || 'Unknown',
    );

    const isNewIp = ipAddress && (!user.ip_addresses || !user.ip_addresses.includes(ipAddress));
    if (isNewIp) {
      await this.userModel.updateOne({ _id: user._id }, { $addToSet: { ip_addresses: ipAddress } });
    }

    await this.notificationService.enqueueNotification({
      receiver_id: user._id.toString(),
      activity_type: NotificationActivityType.SECURITY,
      title: isNewIp ? 'New Login Detected' : 'Successful Login',
      message: isNewIp
        ? `A login to your BridgePay account was detected from a new IP address${ipAddress ? `: ${ipAddress}` : ''}. If this wasn't you, change your password immediately.`
        : `You successfully logged into your BridgePay account.`,
      metadata: {
        login_type: isNewIp ? 'new_ip' : 'trusted',
        ip_address: ipAddress ?? null,
      },
    });

    this.logger.log(`User ${user.email} successfully logged in using ${method}`);

    const accessToken = this.jwtService.sign({
      sub: user._id.toString(),
      email: user.email,
      roles: user.roles,
    });

    await this.refreshTokenService.revokeAllForSession(sessionId);

    const refreshToken = await this.refreshTokenService.createRefreshToken(
      user._id.toString(),
      sessionId,
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: user._id.toString(),
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
        roles: user.roles,
      },
    };
  }

  // ─── TOTP Setup ─────────────────────────────────────────────────────────────

  /**
   * Initiate TOTP setup: generates a secret, persists it (unverified), and returns
   * a QR code data URL + manual key for the authenticator app.
   * Call verifyTotpSetup() with the first code to activate.
   */
  async setupTotp(userId: string): Promise<{ qrCodeDataUrl: string; manualKey: string }> {
    const user = await this.userModel.findById(userId);
    if (!user) throw new NotFoundException('User not found');

    const secret = this.totpService.generateSecret();
    await this.userModel.updateOne({ _id: userId }, { totp_secret: secret });

    return this.totpService.generateQrCode(user.email, secret);
  }

  /**
   * Verify the first TOTP code from the authenticator app to activate TOTP.
   * Returns plaintext backup codes (shown once — not stored in plaintext).
   */
  async verifyTotpSetup(userId: string, token: string): Promise<{ backupCodes: string[] }> {
    const user = await this.userModel.findById(userId).select('+totp_secret');
    if (!user?.totp_secret) {
      throw new BadRequestException('Authenticator app setup has not been initiated.');
    }

    const isValid = this.totpService.verifyToken(user.totp_secret, token);
    if (!isValid) {
      throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const backupCodes = this.totpService.generateBackupCodes();
    const hashedCodes = await this.totpService.hashBackupCodes(backupCodes);

    await this.userModel.updateOne(
      { _id: userId },
      {
        totp_enabled: true,
        totp_verified_at: new Date(),
        totp_backup_codes: hashedCodes,
      },
    );

    this.logger.log(`TOTP enabled for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Authenticator App Enabled',
      message: 'Two-factor authentication via authenticator app has been enabled on your account.',
    });

    return { backupCodes };
  }

  /**
   * Disable TOTP and clear all related fields. Requires password confirmation.
   */
  async disableTotp(userId: string, password: string): Promise<void> {
    const user = await this.userModel.findById(userId).select('+password');
    if (!user) throw new NotFoundException('User not found');

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new AuthException('Incorrect password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    await this.userModel.updateOne(
      { _id: userId },
      {
        totp_enabled: false,
        $unset: { totp_secret: 1, totp_backup_codes: 1, totp_verified_at: 1 },
      },
    );

    this.logger.log(`TOTP disabled for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Authenticator App Disabled',
      message: 'Two-factor authentication via authenticator app has been disabled. If you did not do this, contact support immediately.',
    });
  }

  /**
   * Regenerate backup codes. Requires a valid TOTP token to confirm identity.
   * Returns the new plaintext codes (shown once).
   */
  async regenerateBackupCodes(userId: string, token: string): Promise<{ backupCodes: string[] }> {
    const user = await this.userModel.findById(userId).select('+totp_secret');
    if (!user?.totp_secret || !user.totp_enabled) {
      throw new BadRequestException('Authenticator app is not enabled.');
    }

    const isValid = this.totpService.verifyToken(user.totp_secret, token);
    if (!isValid) {
      throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const backupCodes = this.totpService.generateBackupCodes();
    const hashedCodes = await this.totpService.hashBackupCodes(backupCodes);

    await this.userModel.updateOne({ _id: userId }, { totp_backup_codes: hashedCodes });

    this.logger.log(`Backup codes regenerated for user ${userId}`);

    return { backupCodes };
  }

  /** @deprecated Use authenticate + verifyLogin instead */
  async login(email: string, password: string) {
    const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password.';

    const user = await this.userModel
      .findOne({ email })
      .select('+password');

    if (!user) {
      throw new AuthException(
        INVALID_CREDENTIALS_MESSAGE,
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new AuthException(
        INVALID_CREDENTIALS_MESSAGE,
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    // Fire-and-forget last_login update — non-critical
    this.userModel
      .updateOne({ _id: user._id }, { last_login: moment.utc().toDate() })
      .exec()
      .catch((err) =>
        this.logger.warn(`Failed to update last_login for ${email}`, err),
      );

    const accessToken = this.jwtService.sign({
      sub: user._id.toString(),
      email: user.email,
      roles: user.roles,
    });

    this.logger.log(`User logged in: ${email}`);

    return {
      accessToken,
      user: {
        id: user._id.toString(),
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
        roles: user.roles,
      },
    };
  }

  /**
   * Internal helper to find user by email or phone.
   * includeOtp also pulls in TOTP fields needed by verifyLogin.
   */
  private async findUserByIdentity(
    identity: string,
    includePassword = false,
    includeOtp = false,
  ): Promise<UserDocument | null> {
    const isEmail = identity.includes('@');
    let query: FilterQuery<UserDocument>;

    if (isEmail) {
      query = { email: identity.toLowerCase() };
    } else {
      const normalizedPhone = identity.replace(/\D/g, '');
      query = {
        $or: [
          { 'phone.phone_number': normalizedPhone },
          { 'phone.phone_number': normalizedPhone.replace(/^0/, '') },
          { 'phone.phone_number': '0' + normalizedPhone },
        ],
      };
    }

    const dbQuery = this.userModel.findOne(query);

    const selections: string[] = [];
    if (includePassword) selections.push('+password', '+transaction_pin');
    if (includeOtp) {
      selections.push(
        '+login_otp',
        '+login_otp_expires_at',
        '+login_otp_attempts',
        '+totp_secret',
        '+totp_backup_codes',
      );
    }

    if (selections.length > 0) {
      dbQuery.select(selections.join(' '));
    }

    return dbQuery.exec();
  }

  /**
   * Initiates password reset by sending an OTP to the user's email.
   */
  async initiatePasswordReset(email: string): Promise<void> {
    const user = await this.userModel.findOne({
      email: email.toLowerCase(),
    });

    if (!user) {
      this.logger.warn(
        `Password reset attempted for non-existent email: ${email}`,
      );
      return;
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.userModel.updateOne(
      { _id: user._id },
      {
        security_otp: otp,
        security_otp_expires_at: expiresAt,
      },
    );

    await this.otpService.sendEmailVerification(user.email, otp);
    this.logger.log(`Password reset OTP sent to ${user.email}`);
  }

  /**
   * Resets password using email and OTP.
   */
  async resetPassword(
    email: string,
    otp: string,
    password: string,
  ): Promise<void> {
    const user = await this.userModel
      .findOne({ email: email.toLowerCase() })
      .select('+security_otp +security_otp_expires_at +security_otp_attempts');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (!user.security_otp || user.security_otp !== otp) {
      const attempts = (user.security_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.userModel.updateOne(
          { _id: user._id },
          { $unset: { security_otp: 1, security_otp_expires_at: 1 }, $set: { security_otp_attempts: 0 } },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.userModel.updateOne({ _id: user._id }, { $set: { security_otp_attempts: attempts } });
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(user.security_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await this.userModel.updateOne(
      { _id: user._id },
      {
        password: hashedPassword,
        $unset: { security_otp: 1, security_otp_expires_at: 1 },
        $set: { security_otp_attempts: 0 },
      },
    );

    await this.revokeDeviceCredentials(user._id.toString(), 'password reset');
    this.logger.log(`Password reset successful for ${user.email}`);

    await this.notificationService.enqueueNotification({
      receiver_id: user._id.toString(),
      activity_type: NotificationActivityType.SECURITY,
      title: 'Password Reset Successful',
      message: 'Your password has been reset successfully. If you did not request this, contact support immediately.',
    });
  }

  /**
   * Changes password for an authenticated user.
   */
  async changePassword(
    userId: string,
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    const user = await this.userModel
      .findById(userId)
      .select('+password');

    if (!user) {
      throw new NotFoundException('User not found');
    }

    const isMatch = await bcrypt.compare(oldPassword, user.password);
    if (!isMatch) {
      throw new AuthException(
        'Incorrect old password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await this.userModel.updateOne(
      { _id: user._id },
      { password: hashedPassword },
    );

    await this.revokeDeviceCredentials(userId, 'password changed');
    this.logger.log(`Password changed for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Password Changed',
      message: 'Your account password has been successfully changed. If you did not make this change, contact support immediately.',
    });
  }

  // ─── Fingerprint / Face ID sign-in (device credential) ────────────────────

  private hashSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
  }

  private assertCanSignIn(user: UserDocument): void {
    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (user.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (user.status === UserStatus.INACTIVE) {
      throw new AuthException(
        'Your account is inactive. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
  }

  /**
   * Turns on biometric sign-in for the phone the user just signed in on.
   * Returns the secret once; the phone keeps it behind its own biometric
   * check. At most MAX_DEVICE_CREDENTIALS phones per person; the oldest
   * is switched off first.
   */
  async enableDeviceCredential(userId: string, deviceName?: string | null) {
    const user = await this.userModel.findById(userId);
    if (!user) {
      throw new AuthException('Account not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }
    this.assertCanSignIn(user);

    const active = await this.deviceCredentialModel
      .find({ user_id: userId, revoked_at: null })
      .sort({ created_at: 1 })
      .select('_id')
      .lean();
    const excess = active.length - (MAX_DEVICE_CREDENTIALS - 1);
    if (excess > 0) {
      await this.deviceCredentialModel.updateMany(
        { _id: { $in: active.slice(0, excess).map((c) => c._id) } },
        { $set: { revoked_at: new Date(), revoke_reason: 'replaced by a newer phone' } },
      );
    }

    const secret = randomBytes(32).toString('hex');
    const credential = await this.deviceCredentialModel.create({
      user_id: userId,
      secret_hash: this.hashSecret(secret),
      device_name: deviceName?.slice(0, 80) ?? null,
    });

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Biometric sign-in turned on',
      message: `You can now sign in with your fingerprint or face on ${deviceName || 'a new phone'}. If this wasn't you, change your password now.`,
    });

    return { credential_id: credential._id.toString(), secret };
  }

  /**
   * Signs in with a device credential instead of password + PIN/OTP. A
   * wrong secret switches the credential off at once (someone has the id
   * but not the phone); a right one is replaced, so each secret works once.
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

    const given = Buffer.from(this.hashSecret(secret), 'hex');
    const expected = Buffer.from(credential.secret_hash, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
      await this.deviceCredentialModel.updateOne(
        { _id: credential._id },
        { $set: { revoked_at: new Date(), revoke_reason: 'wrong secret' } },
      );
      this.logger.warn(
        `Device credential ${credentialId} for user ${credential.user_id} used with a wrong secret; switched off`,
      );
      throw refused();
    }

    const user = await this.userModel.findById(credential.user_id);
    if (!user) throw refused();
    this.assertCanSignIn(user);

    const nextSecret = randomBytes(32).toString('hex');
    await this.deviceCredentialModel.updateOne(
      { _id: credential._id },
      { $set: { secret_hash: this.hashSecret(nextSecret), last_used_at: new Date() } },
    );
    await this.userModel.updateOne({ _id: user._id }, { $set: { last_login: moment.utc().toDate() } });

    const session = await this.issueSession(user, 'biometric', ipAddress, userAgent);
    return {
      ...session,
      biometric: { credential_id: credentialId, secret: nextSecret },
    };
  }

  /**
   * "Not you?" or turning it off on the phone: this phone stops signing in
   * by biometrics. Needs the phone's current secret, so knowing a
   * credential id is not enough to switch off someone's Face ID sign-in. A
   * wrong secret changes nothing and says nothing.
   */
  async disableDeviceCredential(credentialId: string, secret: string): Promise<void> {
    if (!Types.ObjectId.isValid(credentialId)) return;
    const credential = await this.deviceCredentialModel
      .findOne({ _id: credentialId, revoked_at: null })
      .select('+secret_hash');
    if (!credential) return;
    const given = Buffer.from(this.hashSecret(secret), 'hex');
    const expected = Buffer.from(credential.secret_hash, 'hex');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return;
    await this.deviceCredentialModel.updateOne(
      { _id: credential._id, revoked_at: null },
      { $set: { revoked_at: new Date(), revoke_reason: 'turned off on the phone' } },
    );
  }

  /** Switches off biometric sign-in on every phone, e.g. after a password change. */
  private async revokeDeviceCredentials(userId: string, reason: string): Promise<void> {
    await this.deviceCredentialModel.updateMany(
      { user_id: userId, revoked_at: null },
      { $set: { revoked_at: new Date(), revoke_reason: reason } },
    );
  }
}
