import * as bcrypt from 'bcrypt';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ConflictException,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import { UserStatus } from '@common/enums/status.enum';
import { UserRole } from '@common/enums/roles.enum';
import { Assistant, AssistantDocument } from '../schemas/assistant.schema';
import { OtpService } from '../../auth/services/otp.service';
import { TotpService } from '../../auth/services/totp.service';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';

@Injectable()
export class AssistantAuthService {
  private readonly logger = new Logger(AssistantAuthService.name);

  constructor(
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly jwtService: JwtService,
    private readonly otpService: OtpService,
    private readonly totpService: TotpService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * Step 1: Check if an assistant account exists for the given email.
   */
  async checkIdentity(email: string): Promise<{ exists: boolean }> {
    const assistant = await this.assistantModel.findOne({ email: email.toLowerCase() });

    if (!assistant) {
      throw new AuthException(
        'No account found with this identity.',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }

    if (assistant.is_deactivated || assistant.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (assistant.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (assistant.status === UserStatus.INACTIVE) {
      throw new AuthException(
        'Your account is inactive. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    return { exists: true };
  }

  /**
   * Step 2: Verify password. Returns whether assistant has a PIN and/or TOTP enabled.
   */
  async authenticate(email: string, password: string): Promise<{ hasPin: boolean; hasTOTP: boolean }> {
    const assistant = await this.assistantModel
      .findOne({ email: email.toLowerCase() })
      .select('+password +transaction_pin');

    if (!assistant) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (assistant.is_deactivated || assistant.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (assistant.status === UserStatus.SUSPENDED) {
      throw new AuthException(
        'Your account has been suspended. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (assistant.status === UserStatus.INACTIVE) {
      throw new AuthException(
        'Your account is inactive. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    const passwordMatches = await bcrypt.compare(password, assistant.password);
    if (!passwordMatches) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    return { hasPin: !!assistant.transaction_pin, hasTOTP: assistant.totp_enabled };
  }

  /**
   * 2FA fallback: Generate and email a 6-digit OTP (re-verifies password first).
   */
  async requestLoginOtp(email: string, password: string): Promise<void> {
    const assistant = await this.assistantModel
      .findOne({ email: email.toLowerCase() })
      .select('+password');

    if (!assistant) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const passwordMatches = await bcrypt.compare(password, assistant.password);
    if (!passwordMatches) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.assistantModel.updateOne(
      { _id: assistant._id },
      { login_otp: otp, login_otp_expires_at: expiresAt },
    );

    await this.otpService.sendEmailVerification(assistant.email, otp);
    this.logger.log(`Login OTP sent to assistant ${assistant.email}`);
  }

  /**
   * Step 3: Verify 4-digit PIN, 6-digit OTP, TOTP code, or backup code. Issues JWT + refresh token.
   */
  async verifyLogin(
    email: string,
    password: string,
    method: 'pin' | 'otp' | 'totp' | 'backup',
    code: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const assistant = await this.assistantModel
      .findOne({ email: email.toLowerCase() })
      .select(
        '+password +transaction_pin +login_otp +login_otp_expires_at +login_otp_attempts +totp_secret +totp_backup_codes',
      );

    if (!assistant) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const passwordMatches = await bcrypt.compare(password, assistant.password);
    if (!passwordMatches) {
      throw new AuthException('Invalid email or password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (method === 'otp') {
      const isDevOrStaging =
        process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'staging';
      const isBypass = isDevOrStaging && code === '123456';

      if (!isBypass && (!assistant.login_otp || assistant.login_otp !== code)) {
        const attempts = (assistant.login_otp_attempts ?? 0) + 1;
        if (attempts >= 5) {
          await this.assistantModel.updateOne(
            { _id: assistant._id },
            {
              $unset: { login_otp: 1, login_otp_expires_at: 1 },
              $set: { login_otp_attempts: 0 },
            },
          );
          throw new AuthException(
            'Too many incorrect attempts. Please request a new OTP.',
            ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
          );
        }
        await this.assistantModel.updateOne(
          { _id: assistant._id },
          { $set: { login_otp_attempts: attempts } },
        );
        throw new AuthException('Invalid verification code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      if (!isBypass && this.otpService.isExpired(assistant.login_otp_expires_at!)) {
        throw new AuthException(
          'Verification code has expired. Please request a new one.',
          ErrorCodes.TOKEN_EXPIRED,
        );
      }

      await this.assistantModel.updateOne(
        { _id: assistant._id },
        {
          $unset: { login_otp: 1, login_otp_expires_at: 1 },
          $set: { last_login: new Date(), login_otp_attempts: 0 },
        },
      );
    } else if (method === 'pin') {
      if (!assistant.transaction_pin) {
        throw new AuthException('Transaction PIN is not set up.', ErrorCodes.VALIDATION_ERROR);
      }

      await verifyTransactionPin(
        this.assistantModel,
        assistant._id,
        assistant.transaction_pin,
        code,
      );

      await this.assistantModel.updateOne(
        { _id: assistant._id },
        { $set: { last_login: new Date() } },
      );
    } else if (method === 'totp') {
      if (!assistant.totp_enabled || !assistant.totp_secret) {
        throw new AuthException('Authenticator app is not configured.', ErrorCodes.VALIDATION_ERROR);
      }

      const isValid = this.totpService.verifyToken(assistant.totp_secret, code);
      if (!isValid) {
        throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      await this.assistantModel.updateOne(
        { _id: assistant._id },
        { $set: { last_login: new Date() } },
      );
    } else if (method === 'backup') {
      if (!assistant.totp_enabled || !assistant.totp_backup_codes?.length) {
        throw new AuthException('No backup codes are available.', ErrorCodes.VALIDATION_ERROR);
      }

      const codeIndex = await this.totpService.findMatchingBackupCode(code, assistant.totp_backup_codes);
      if (codeIndex === -1) {
        throw new AuthException('Invalid backup code.', ErrorCodes.INVALID_CREDENTIALS);
      }

      const newCodes = [...assistant.totp_backup_codes];
      newCodes.splice(codeIndex, 1);
      await this.assistantModel.updateOne(
        { _id: assistant._id },
        { $set: { last_login: new Date(), totp_backup_codes: newCodes } },
      );
    }

    const sessionId = await this.sessionService.createSession(
      assistant._id.toString(),
      ipAddress || 'Unknown',
      userAgent || 'Unknown',
    );

    const isNewIp =
      ipAddress && (!assistant.ip_addresses || !assistant.ip_addresses.includes(ipAddress));
    if (isNewIp) {
      await this.assistantModel.updateOne(
        { _id: assistant._id },
        { $addToSet: { ip_addresses: ipAddress } },
      );
    }

    this.logger.log(`Assistant ${assistant.email} logged in via ${method}`);

    const accessToken = this.jwtService.sign({
      sub: assistant._id.toString(),
      email: assistant.email,
      roles: [UserRole.PAYMENT_ASSISTANT],
    });

    await this.refreshTokenService.revokeAllForSession(sessionId);

    const refreshToken = await this.refreshTokenService.createRefreshToken(
      assistant._id.toString(),
      sessionId,
    );

    // Send login security notification (fire-and-forget — never block auth)
    void this.notificationService.enqueueNotification({
      receiver_id: assistant._id.toString(),
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.SECURITY,
      title: isNewIp ? 'New Login Detected' : 'Successful Login',
      message: isNewIp
        ? `A login was detected from a new device or location (${ipAddress ?? 'unknown IP'}). If this was not you, contact support immediately.`
        : `You logged in successfully${ipAddress ? ` from ${ipAddress}` : ''}.`,
      metadata: {
        login_type: isNewIp ? 'new_ip' : 'trusted',
        ip_address: ipAddress ?? null,
      },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: assistant._id.toString(),
        email: assistant.email,
        firstname: assistant.firstname,
        lastname: assistant.lastname,
        roles: assistant.roles,
      },
    };
  }

  // ─── TOTP Setup ─────────────────────────────────────────────────────────────

  /**
   * Initiate TOTP setup: generates a secret, persists it (unverified), and returns
   * a QR code data URL + manual key for the authenticator app.
   */
  async setupTotp(assistantId: string): Promise<{ qrCodeDataUrl: string; manualKey: string }> {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Assistant not found');

    const secret = this.totpService.generateSecret();
    await this.assistantModel.updateOne({ _id: assistantId }, { totp_secret: secret });

    return this.totpService.generateQrCode(assistant.email, secret, 'BridgePay PA');
  }

  /**
   * Verify the first TOTP code to activate. Returns plaintext backup codes (shown once).
   */
  async verifyTotpSetup(assistantId: string, token: string): Promise<{ backupCodes: string[] }> {
    const assistant = await this.assistantModel.findById(assistantId).select('+totp_secret');
    if (!assistant?.totp_secret) {
      throw new BadRequestException('Authenticator app setup has not been initiated.');
    }

    const isValid = this.totpService.verifyToken(assistant.totp_secret, token);
    if (!isValid) {
      throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const backupCodes = this.totpService.generateBackupCodes();
    const hashedCodes = await this.totpService.hashBackupCodes(backupCodes);

    await this.assistantModel.updateOne(
      { _id: assistantId },
      {
        totp_enabled: true,
        totp_verified_at: new Date(),
        totp_backup_codes: hashedCodes,
      },
    );

    this.logger.log(`TOTP enabled for assistant ${assistantId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: assistantId,
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.SECURITY,
      title: 'Authenticator App Enabled',
      message: 'Two-factor authentication via authenticator app has been enabled on your account.',
    });

    return { backupCodes };
  }

  /**
   * Disable TOTP and clear all related fields. Requires password confirmation.
   */
  async disableTotp(assistantId: string, password: string): Promise<void> {
    const assistant = await this.assistantModel.findById(assistantId).select('+password');
    if (!assistant) throw new NotFoundException('Assistant not found');

    const passwordMatches = await bcrypt.compare(password, assistant.password);
    if (!passwordMatches) {
      throw new AuthException('Incorrect password.', ErrorCodes.INVALID_CREDENTIALS);
    }

    await this.assistantModel.updateOne(
      { _id: assistantId },
      {
        totp_enabled: false,
        $unset: { totp_secret: 1, totp_backup_codes: 1, totp_verified_at: 1 },
      },
    );

    this.logger.log(`TOTP disabled for assistant ${assistantId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: assistantId,
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.SECURITY,
      title: 'Authenticator App Disabled',
      message: 'Two-factor authentication via authenticator app has been disabled. If you did not do this, contact support immediately.',
    });
  }

  /**
   * Regenerate backup codes. Requires a valid TOTP token to confirm identity.
   */
  async regenerateBackupCodes(assistantId: string, token: string): Promise<{ backupCodes: string[] }> {
    const assistant = await this.assistantModel.findById(assistantId).select('+totp_secret');
    if (!assistant?.totp_secret || !assistant.totp_enabled) {
      throw new BadRequestException('Authenticator app is not enabled.');
    }

    const isValid = this.totpService.verifyToken(assistant.totp_secret, token);
    if (!isValid) {
      throw new AuthException('Invalid authenticator code.', ErrorCodes.INVALID_CREDENTIALS);
    }

    const backupCodes = this.totpService.generateBackupCodes();
    const hashedCodes = await this.totpService.hashBackupCodes(backupCodes);

    await this.assistantModel.updateOne({ _id: assistantId }, { totp_backup_codes: hashedCodes });

    this.logger.log(`Backup codes regenerated for assistant ${assistantId}`);

    return { backupCodes };
  }

  // ─── Token Refresh ───────────────────────────────────────────────────────────

  /**
   * Rotate the refresh token and issue a new access token for an assistant.
   */
  async refreshToken(rawToken: string): Promise<{ accessToken: string; newRefreshToken: string }> {
    const { newRawToken, userId, sessionId } =
      await this.refreshTokenService.rotateRefreshToken(rawToken);

    const assistant = await this.assistantModel.findById(userId);
    if (!assistant) {
      throw new UnauthorizedException('Assistant not found');
    }
    if (assistant.is_deactivated || assistant.status === UserStatus.DEACTIVATED) {
      throw new UnauthorizedException(
        'Your account has been deactivated. Please contact support for assistance.',
      );
    }
    if (assistant.status === UserStatus.SUSPENDED) {
      throw new UnauthorizedException(
        'Your account has been suspended. Please contact support for assistance.',
      );
    }

    const accessToken = this.jwtService.sign({
      sub: assistant._id.toString(),
      email: assistant.email,
      roles: [UserRole.PAYMENT_ASSISTANT],
      sid: sessionId,
    });

    return { accessToken, newRefreshToken: newRawToken };
  }

  /**
   * Set the transaction PIN for an authenticated assistant.
   */
  async createPin(assistantId: string, pin: string): Promise<void> {
    const assistant = await this.assistantModel
      .findById(assistantId)
      .select('+transaction_pin');

    if (!assistant) {
      throw new NotFoundException('Assistant not found');
    }

    if (assistant.transaction_pin) {
      throw new ConflictException('A transaction PIN is already set. Use change PIN to update it.');
    }

    const hashedPin = await bcrypt.hash(pin, 10);
    await this.assistantModel.updateOne(
      { _id: assistantId },
      { transaction_pin: hashedPin },
    );

    this.logger.log(`Transaction PIN set for assistant ${assistantId}`);
  }

  /**
   * Initiate password reset — generates OTP and emails it.
   */
  async initiatePasswordReset(email: string): Promise<void> {
    const assistant = await this.assistantModel.findOne({ email: email.toLowerCase() });

    if (!assistant) {
      this.logger.warn(`Password reset attempted for non-existent assistant: ${email}`);
      return;
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.assistantModel.updateOne(
      { _id: assistant._id },
      { security_otp: otp, security_otp_expires_at: expiresAt },
    );

    await this.otpService.sendEmailVerification(assistant.email, otp);
    this.logger.log(`Password reset OTP sent to assistant ${assistant.email}`);
  }

  /**
   * Reset password using the emailed OTP.
   */
  async resetPassword(email: string, otp: string, password: string): Promise<void> {
    const assistant = await this.assistantModel
      .findOne({ email: email.toLowerCase() })
      .select('+security_otp +security_otp_expires_at +security_otp_attempts');

    if (!assistant) {
      throw new NotFoundException('Account not found');
    }

    if (!assistant.security_otp || assistant.security_otp !== otp) {
      const attempts = (assistant.security_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.assistantModel.updateOne(
          { _id: assistant._id },
          {
            $unset: { security_otp: 1, security_otp_expires_at: 1 },
            $set: { security_otp_attempts: 0 },
          },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.assistantModel.updateOne(
        { _id: assistant._id },
        { $set: { security_otp_attempts: attempts } },
      );
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(assistant.security_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await this.assistantModel.updateOne(
      { _id: assistant._id },
      {
        password: hashedPassword,
        $unset: { security_otp: 1, security_otp_expires_at: 1 },
        $set: { security_otp_attempts: 0 },
      },
    );

    this.logger.log(`Password reset successful for assistant ${assistant.email}`);

    void this.notificationService.enqueueNotification({
      receiver_id: assistant._id.toString(),
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.SECURITY,
      title: 'Password Changed',
      message: 'Your BridgePay assistant account password was successfully changed. If you did not initiate this, contact support immediately.',
    });
  }

  async logout(rawToken: string): Promise<void> {
    await this.refreshTokenService.revokeRefreshToken(rawToken);
  }
}
