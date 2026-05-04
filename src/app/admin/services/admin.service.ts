import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcrypt';
import { ulid } from 'ulid';
import { Admin, AdminDocument } from '../schemas/admin.schema';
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
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
  ) {}

  async coldInviteAdmin(dto: ColdInviteAdminDto) {
    const adminSecret = this.configService.get<string>('ADMIN_SECRET');
    if (dto.secret !== adminSecret) {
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

    const tempPassword = Math.random().toString(36).slice(-10);
    const hashedPassword = await bcrypt.hash(tempPassword, 10);

    const admin = await this.adminModel.create({
      id: ulid(),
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
        <div style="font-family: sans-serif; max-width: 600px; margin: auto; padding: 20px; border: 1px solid #eee; border-radius: 10px;">
          <h2 style="color: #7c3aed;">Welcome to BridgePay, ${dto.firstname}!</h2>
          <p>You have been invited to join the BridgePay Admin Portal as a <strong>${dto.role}</strong>.</p>
          <div style="background: #f3f4f6; padding: 15px; border-radius: 8px; margin: 20px 0;">
            <p style="margin: 0;">Your temporary password is:</p>
            <h3 style="margin: 5px 0; color: #1f2937;">${tempPassword}</h3>
          </div>
          <p>Please log in and change your password immediately to secure your account.</p>
          <a href="${this.configService.get('DASHBOARD_URL')}/admin/login" 
             style="display: inline-block; background: #7c3aed; color: white; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold;">
            Login to Portal
          </a>
          <p style="margin-top: 20px; font-size: 0.875rem; color: #6b7280;">If you didn't expect this invitation, please ignore this email.</p>
        </div>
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
      { id: admin.id },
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
      throw new AuthException('Incorrect OTP.', ErrorCodes.INVALID_CREDENTIALS);
    }

    if (this.otpService.isExpired(admin.login_otp_expires_at!)) {
      throw new AuthException('OTP has expired.', ErrorCodes.TOKEN_EXPIRED);
    }

    const updateData: UpdateQuery<AdminDocument> = {
      $unset: { login_otp: 1, login_otp_expires_at: 1 },
      last_login: new Date(),
    };

    if (admin.status === UserStatus.INVITED) {
      updateData.status = UserStatus.ACTIVE;
    }

    await this.adminModel.updateOne({ id: admin.id }, updateData);

    const accessToken = this.jwtService.sign({
      sub: admin.id as string,
      email: admin.email,
      roles: [admin.role],
    });

    this.logger.log(`Admin logged in: ${admin.email}`);

    return {
      accessToken,
      admin: {
        id: admin.id as string,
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
    if (includeOtp) selections.push('+login_otp', '+login_otp_expires_at');

    if (selections.length > 0) dbQuery.select(selections.join(' '));
    return dbQuery.exec();
  }
}
