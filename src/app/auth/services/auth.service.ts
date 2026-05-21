import * as moment from 'moment';
import {
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, UpdateQuery } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { OtpService } from './otp.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from './refresh-token.service';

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
    private readonly notificationService: NotificationService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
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
    return { exists: true };
  }

  /**
   * Step 2: Authenticate with password and trigger OTP.
   */
  async authenticate(identity: string, password: string, ipAddress?: string): Promise<void> {
    const user = await this.findUserByIdentity(identity, true);

    if (!user) {
      throw new AuthException(
        'Invalid identity or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    const passwordMatches = await bcrypt.compare(password, user.password);
    if (!passwordMatches) {
      throw new AuthException(
        'Invalid identity or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    // Generate and send OTP
    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.userModel.updateOne(
      { _id: user._id },
      {
        login_otp: otp,
        login_otp_expires_at: expiresAt,
      },
    );

    // Send OTP via email
    // Note: If we had SMS, we'd check if it's a phone number and send SMS instead.
    // For now, we follow the design which shows "Verify Your Email".
    const isNewIp = !!(ipAddress && !user.ip_addresses?.includes(ipAddress));
    await this.otpService.sendEmailVerification(user.email, otp, {
      isNewIp,
      ipAddress,
    });

    this.logger.log(`Login OTP sent to ${user.email}`);
  }

  /**
   * Step 3: Verify OTP and issue JWT.
   */
  async verifyOtp(identity: string, otp: string, ipAddress?: string, userAgent?: string) {
    const user = await this.findUserByIdentity(identity, false, true);

    if (!user) {
      throw new AuthException(
        'Invalid request.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (user.is_deactivated || user.status === UserStatus.DEACTIVATED) {
      throw new AuthException(
        'Your account has been deactivated. Please contact support for assistance.',
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (!user.login_otp || user.login_otp !== otp) {
      const attempts = (user.login_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.userModel.updateOne(
          { _id: user._id },
          { $unset: { login_otp: 1, login_otp_expires_at: 1 }, $set: { login_otp_attempts: 0 } },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.userModel.updateOne({ _id: user._id }, { $set: { login_otp_attempts: attempts } });
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(user.login_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    // Detect if IP is new
    const isNewIp = !!(ipAddress && !user.ip_addresses?.includes(ipAddress));
    const updateOps: UpdateQuery<UserDocument> = {
      $unset: { login_otp: 1, login_otp_expires_at: 1 },
      $set: { last_login: moment.utc().toDate(), login_otp_attempts: 0 },
    };

    if (isNewIp) {
      updateOps.$addToSet = { ip_addresses: ipAddress };
    }

    // Clear OTP and update last_login
    await this.userModel.updateOne({ _id: user._id }, updateOps);

    // Create session
    const sessionId = await this.sessionService.createSession(
      user._id.toString(),
      ipAddress ?? 'unknown',
      userAgent || 'unknown',
    );

    const accessToken = this.jwtService.sign({
      sub: user._id.toString(),
      email: user.email,
      roles: user.roles,
      sid: sessionId,
    });

    this.logger.log(
      `User logged in via 3-step auth: ${user.email} (IP: ${ipAddress ?? 'unknown'}, New: ${isNewIp})`,
    );

    // Always send a login email, but vary the content:
    //   trusted IP  → simple "Successful Login" confirmation, no warning
    //   new/unknown IP → "New Login Detected" with the IP and a security warning
    // The email template branches on metadata.login_type.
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

  /** @deprecated Use authenticate + verifyOtp instead */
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
      // Basic normalization: remove non-digits
      const normalizedPhone = identity.replace(/\D/g, '');
      // Match if the phone_number field contains the identity (allowing for leading zero differences)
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
    if (includePassword) selections.push('+password');
    if (includeOtp) selections.push('+login_otp', '+login_otp_expires_at', '+login_otp_attempts');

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
      // For security, don't reveal if user doesn't exist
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

    // Send password reset OTP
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

    this.logger.log(`Password changed for user ${userId}`);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Password Changed',
      message: 'Your account password has been successfully changed. If you did not make this change, contact support immediately.',
    });
  }
}
