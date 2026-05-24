import { timingSafeEqual, randomBytes, createHash } from 'crypto';
import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { Admin, AdminDocument } from '../schemas/admin.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Transaction, TransactionDocument } from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { UserStatus } from '@common/enums/status.enum';
import { ColdInviteAdminDto, InviteAdminDto } from '../dtos/admin.dto';
import { MailService } from '@app/modules/mail/mail.service';
import { OtpService } from '@app/auth/services/otp.service';
import { JwtService } from '@nestjs/jwt';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';

@Injectable()
export class AdminService {
  private readonly logger = new Logger(AdminService.name);

  constructor(
    @InjectModel(Admin.name) private readonly adminModel: Model<AdminDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Transaction.name) private readonly transactionModel: Model<TransactionDocument>,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
  ) {}

  async getDashboardSummary() {
    const [usersCount, txCount, volumeResult, revenueResult] = await Promise.all([
      this.userModel.countDocuments(),
      this.transactionModel.countDocuments(),
      this.transactionModel.aggregate([
        { $match: { status: TransactionStatus.SUCCESS } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]) as Promise<Array<{ total: number }>>,
      this.transactionModel.aggregate([
        { $match: { status: TransactionStatus.SUCCESS } },
        { $group: { _id: null, total: { $sum: '$fee.total_bridgepay' } } }
      ]) as Promise<Array<{ total: number }>>
    ]);

    return {
      all_users: usersCount,
      total_transactions: txCount,
      total_transactions_volume: volumeResult[0]?.total || 0,
      total_revenue: revenueResult[0]?.total || 0,
    };
  }

  async getDashboardAnalytics(year?: number) {
    const targetYear = year || new Date().getFullYear();
    const startDate = new Date(targetYear, 0, 1);
    const endDate = new Date(targetYear, 11, 31, 23, 59, 59, 999);

    const monthlyStats: Array<{ _id: { month: number }, total: number, success: number }> = await this.transactionModel.aggregate([
      {
        $match: {
          created_at: { $gte: startDate, $lte: endDate }
        }
      },
      {
        $group: {
          _id: { month: { $month: '$created_at' } },
          total: { $sum: 1 },
          success: {
            $sum: {
              $cond: [{ $eq: ['$status', TransactionStatus.SUCCESS] }, 1, 0]
            }
          }
        }
      },
      {
        $sort: { '_id.month': 1 }
      }
    ]);

    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const analytics = Array.from({ length: 12 }, (_, i) => {
      const monthData = monthlyStats.find(s => s._id.month === i + 1);
      const total = monthData?.total || 0;
      const success = monthData?.success || 0;
      return {
        month: monthNames[i],
        success_rate: total > 0 ? (success / total) * 100 : 0
      };
    });

    return analytics;
  }

  async coldInviteAdmin(dto: ColdInviteAdminDto) {
    const adminSecret = this.configService.get<string>('ADMIN_SECRET');
    if (!adminSecret) {
      throw new UnauthorizedException('Admin bootstrapping is not configured');
    }
    // Hash both values to equal length before comparing to prevent timing attacks
    const expected = createHash('sha256').update(adminSecret).digest();
    const received = createHash('sha256').update(dto.secret).digest();
    if (!timingSafeEqual(expected, received)) {
      throw new UnauthorizedException('Invalid admin secret');
    }

    return this.createAdminInvitation(dto);
  }

  async inviteAdmin(dto: InviteAdminDto) {
    return this.createAdminInvitation(dto);
  }

  private async createAdminInvitation(dto: Omit<ColdInviteAdminDto, 'secret'>) {
    const existing = await this.adminModel.findOne({
      email: dto.email.toLowerCase(),
    });
    if (existing) {
      throw new AuthException(
        'A user with this email already exists.',
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const tempPassword = randomBytes(16).toString('base64url').slice(0, 20);
    const hashedPassword = await bcrypt.hash(tempPassword, 10);

    const admin = await this.adminModel.create({
      firstname: dto.firstname,
      lastname: dto.lastname,
      email: dto.email.toLowerCase(),
      password: hashedPassword,
      role: dto.role,
      status: UserStatus.INVITED,
    });

    // Send invitation email
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: dto.email,
      subject: 'Welcome to BridgePay Admin Portal',
      html: `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Welcome to BridgePay Portal</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap" rel="stylesheet">
  <style>
    body, table, td, p, a, li, h1, h2, h3, h4, h5, h6, div, span, strong {
      font-family: 'Rethink Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;font-family:'Rethink Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="100%" max-width="580" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <!-- Top Accent -->
          <tr>
            <td style="background-color:#6c63ff;height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          
          <!-- Header -->
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:11px;color:#6c63ff;font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">🛡️ Administrative Invitation</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:16px 40px 24px 40px;">
              <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;font-weight:700;">Welcome to BridgePay, ${dto.firstname}!</h2>
              <p style="margin:0 0 20px 0;font-size:15px;color:#4f4f66;line-height:1.6;font-weight:400;">
                You have been officially invited to join the BridgePay Admin Portal as an administrator with the role of <strong style="color:#1a1a2e;text-transform:capitalize;">${dto.role}</strong>.
              </p>

              <!-- Credentials Box -->
              <div style="background-color:#f5f3ff;border:1px dashed #d1c4e9;border-radius:12px;padding:24px;margin:28px 0;text-align:center;">
                <div style="font-size:11px;color:#88889d;font-weight:600;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Your Temporary Password</div>
                <div style="font-size:28px;font-weight:800;letter-spacing:1.5px;color:#6c63ff;font-family:monospace;word-break:break-all;">${tempPassword}</div>
                <div style="font-size:12px;color:#88889d;margin-top:12px;font-weight:500;">
                  Copy this temporary password to log in and set up your permanent secure credentials.
                </div>
              </div>

              <!-- CTA Button -->
              <div style="text-align:center;margin:32px 0;">
                <a href="${this.configService.get('DASHBOARD_URL')}/admin/login" target="_blank"
                   style="display:inline-block;background-color:#6c63ff;color:#ffffff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 2px 6px rgba(108,99,255,0.25);">
                  Login to Admin Portal
                </a>
              </div>

              <div style="background-color:#fffdf6;border:1px solid #ffeeba;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#856404;line-height:1.6;font-weight:500;">
                  🔒&nbsp; <strong>Security Warning:</strong> For maximum account safety, you are required to change your temporary password immediately upon your first login. Do not share this email or credential.
                </p>
              </div>

              <p style="margin:0;font-size:13px;color:#a3a3bb;line-height:1.5;">
                If you did not request or expect this administrative invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding:24px 40px;background-color:#f9f9fb;border-top:1px solid #eef0f3;text-align:center;">
              <p style="margin:0 0 12px 0;font-size:12px;color:#88889d;line-height:1.8;">
                &#x2709;&nbsp; Email: <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;font-weight:500;">support@bridgepay.com.ng</a><br>
                &#x1F4DE;&nbsp; Support (Calls & WhatsApp): <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;font-weight:500;">+234 913 382 0885</a>
              </p>
              <p style="margin:16px 0 0 0;font-size:11px;color:#a3a3bb;font-weight:500;">
                Copyright &copy; ${moment.utc().toDate().getFullYear()} BridgePay. All rights reserved. &middot; <a href="https://bridgepay.com.ng" target="_blank" style="color:#a3a3bb;text-decoration:underline;">www.bridgepay.com.ng</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
      `,
    });

    this.logger.log(`Admin invited successfully: ${dto.email}`);
    return admin;
  }

  // ─── Authentication Flow ───────────────────────────────────────────────────

  async checkAdminIdentity(identity: string) {
    const admin = await this.findAdminByIdentity(identity);
    if (!admin) {
      throw new AuthException(
        'No admin account found with this identity.',
        ErrorCodes.RESOURCE_NOT_FOUND,
      );
    }
    return { exists: true };
  }

  async authenticateAdmin(identity: string, password: string) {
    const admin = await this.findAdminByIdentity(identity, true);
    if (!admin) {
      throw new AuthException(
        'Invalid identity or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const isMatch = await bcrypt.compare(password, admin.password);
    if (!isMatch) {
      throw new AuthException(
        'Invalid identity or password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (
      admin.status === UserStatus.SUSPENDED ||
      admin.status === UserStatus.DEACTIVATED
    ) {
      throw new AuthException(
        'Your account is currently disabled. Please contact the super admin.',
        ErrorCodes.UNAUTHORIZED,
      );
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.adminModel.updateOne(
      { _id: admin._id },
      { login_otp: otp, login_otp_expires_at: expiresAt },
    );

    await this.otpService.sendEmailVerification(admin.email, otp);
    this.logger.log(`Admin Login OTP triggered for ${admin.email}`);
  }

  async verifyAdminOtp(identity: string, otp: string) {
    const admin = await this.findAdminByIdentity(identity, false, true);
    if (!admin) {
      throw new AuthException(
        'Invalid request.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    if (!admin.login_otp || admin.login_otp !== otp) {
      const attempts = (admin.login_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.adminModel.updateOne(
          { _id: admin._id },
          { $unset: { login_otp: 1, login_otp_expires_at: 1 }, $set: { login_otp_attempts: 0 } },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.adminModel.updateOne({ _id: admin._id }, { $set: { login_otp_attempts: attempts } });
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(admin.login_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const updateData: UpdateQuery<AdminDocument> = {
      $unset: { login_otp: 1, login_otp_expires_at: 1 },
      $set: { last_login: moment.utc().toDate(), login_otp_attempts: 0 },
    };

    if (admin.status === UserStatus.INVITED) {
      (updateData.$set as Record<string, unknown>).status = UserStatus.ACTIVE;
    }

    await this.adminModel.updateOne({ _id: admin._id }, updateData);

    const accessToken = this.jwtService.sign({
      sub: admin._id.toString(),
      email: admin.email,
      roles: [admin.role],
    });

    this.logger.log(`Admin logged in: ${admin.email}`);

    return {
      accessToken,
      admin: {
        id: admin._id.toString(),
        email: admin.email,
        firstname: admin.firstname,
        lastname: admin.lastname,
        role: admin.role,
        status:
          admin.status === UserStatus.INVITED ? UserStatus.ACTIVE : admin.status,
      },
    };
  }

  private async findAdminByIdentity(
    identity: string,
    includePassword = false,
    includeOtp = false,
  ): Promise<AdminDocument | null> {
    const query = {
      email: identity.toLowerCase(),
    };

    const dbQuery = this.adminModel.findOne(query);
    const selections: string[] = [];
    if (includePassword) selections.push('+password');
    if (includeOtp) selections.push('+login_otp', '+login_otp_expires_at', '+login_otp_attempts');

    if (selections.length > 0) dbQuery.select(selections.join(' '));
    return dbQuery.exec();
  }

  // ─── Password Management ──────────────────────────────────────────────────

  async initiatePasswordReset(email: string): Promise<void> {
    const admin = await this.adminModel.findOne({
      email: email.toLowerCase(),
    });

    if (!admin) {
      this.logger.warn(`Admin Password reset attempted for non-existent email: ${email}`);
      return;
    }

    const otp = this.otpService.generate();
    const expiresAt = this.otpService.expiresAt();

    await this.adminModel.updateOne(
      { _id: admin._id },
      {
        security_otp: otp,
        security_otp_expires_at: expiresAt,
      },
    );

    // Send password reset OTP
    await this.otpService.sendEmailVerification(admin.email, otp);
    this.logger.log(`Admin Password reset OTP sent to ${admin.email}`);
  }

  async resetPassword(
    email: string,
    otp: string,
    password: string,
  ): Promise<void> {
    const admin = await this.adminModel
      .findOne({ email: email.toLowerCase() })
      .select('+security_otp +security_otp_expires_at +security_otp_attempts');

    if (!admin) {
      throw new AuthException('User not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    if (!admin.security_otp || admin.security_otp !== otp) {
      const attempts = (admin.security_otp_attempts ?? 0) + 1;
      if (attempts >= 5) {
        await this.adminModel.updateOne(
          { _id: admin._id },
          { $unset: { security_otp: 1, security_otp_expires_at: 1 }, $set: { security_otp_attempts: 0 } },
        );
        throw new AuthException(
          'Too many incorrect OTP attempts. Please request a new code.',
          ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
        );
      }
      await this.adminModel.updateOne({ _id: admin._id }, { $set: { security_otp_attempts: attempts } });
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(admin.security_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    await this.adminModel.updateOne(
      { _id: admin._id },
      {
        password: hashedPassword,
        $unset: { security_otp: 1, security_otp_expires_at: 1 },
        $set: { security_otp_attempts: 0 },
      },
    );

    this.logger.log(`Admin Password reset successful for ${admin.email}`);

    // Send an email notifying the admin of the password reset
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: admin.email,
      subject: 'BridgePay Admin Password Reset Successful',
      html: `
      <div style="font-family: sans-serif; padding: 20px;">
        <h2>Password Reset Successful</h2>
        <p>Your BridgePay admin account password has been reset successfully.</p>
        <p style="color: red;"><strong>Security Warning:</strong> If you did not request this, please contact the Super Admin immediately.</p>
      </div>`,
    });
  }

  async changePassword(
    adminId: string,
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    const admin = await this.adminModel
      .findById(adminId)
      .select('+password');

    if (!admin) {
      throw new AuthException('Admin not found', ErrorCodes.RESOURCE_NOT_FOUND);
    }

    const isMatch = await bcrypt.compare(oldPassword, admin.password);
    if (!isMatch) {
      throw new AuthException(
        'Incorrect old password.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    await this.adminModel.updateOne(
      { _id: admin._id },
      { password: hashedPassword },
    );

    this.logger.log(`Password changed for admin ${adminId}`);

    // Send an email notifying the admin of the password change
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: admin.email,
      subject: 'BridgePay Admin Password Changed',
      html: `
      <div style="font-family: sans-serif; padding: 20px;">
        <h2>Password Changed</h2>
        <p>Your BridgePay admin account password has been changed successfully.</p>
        <p style="color: red;"><strong>Security Warning:</strong> If you did not make this change, please contact the Super Admin immediately.</p>
      </div>`,
    });
  }
}
