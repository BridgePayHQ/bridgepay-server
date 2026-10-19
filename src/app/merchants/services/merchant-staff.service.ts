import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { MailService } from '../../modules/mail/mail.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import { MerchantDocument } from '../schemas/merchant.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { assertRole } from '../merchant-roles';
import { staffStatus } from '../staff-status';
import {
  MerchantDeviceCredential,
  MerchantDeviceCredentialDocument,
} from '../schemas/merchant-device-credential.schema';
import type { ChangeStaffRoleDto, InviteStaffDto } from '../dtos/staff.dto';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { DEFAULT_RESET_PAGE_URL } from '../reset-page';
import { emailLink, escapeHtml } from '../email-html';

/** An invitation link stays good for a week; a resend issues a new one. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
const BCRYPT_ROUNDS = 10;

/** Only the owner manages the team (SRD §5.5: "everything, including inviting staff"). */
const CAN_MANAGE_STAFF: readonly MerchantRole[] = [MerchantRole.OWNER];

const ROLE_NAMES: Record<MerchantRole, string> = {
  [MerchantRole.OWNER]: 'Owner',
  [MerchantRole.ADMIN]: 'Admin',
  [MerchantRole.TREASURER]: 'Treasurer',
  [MerchantRole.APPROVER]: 'Approver',
};

/** One staff member as the app lists them. */
export interface StaffMemberView {
  id: string;
  name: string;
  email: string;
  role: MerchantRole;
  /** "invited" until they set a password from their invitation link. */
  status: 'active' | 'invited';
  is_me: boolean;
}

/**
 * The owner's team management: invite staff by email, change their role,
 * resend an invitation, remove someone. An invited person gets a link to
 * set their password (the same link a password reset uses, valid for a
 * week); until they do, they show as invited and cannot sign in. Removing
 * someone deactivates their account and signs them out everywhere.
 */
@Injectable()
export class MerchantStaffService {
  private readonly logger = new Logger(MerchantStaffService.name);

  constructor(
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly sessionService: SessionService,
    private readonly notifications: MerchantNotificationsService,
    @InjectModel(MerchantDeviceCredential.name)
    private readonly deviceCredentialModel: Model<MerchantDeviceCredentialDocument>,
  ) {}

  // ─── Invite ───────────────────────────────────────────────────────────────

  async invite(staffId: string, dto: InviteStaffDto): Promise<StaffMemberView> {
    const { staff: owner, merchant } = await this.ownerContext(
      staffId,
      'invite staff',
    );
    const merchantId = merchant._id.toString();
    const email = dto.email.trim().toLowerCase();

    const existing = await this.merchantUserModel.findOne({ email });
    if (existing && existing.merchant_id !== merchantId) {
      throw new CustomException(
        'This email already belongs to another BridgePay organisation. Use a different email.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }
    if (existing && !existing.is_deactivated) {
      throw new CustomException(
        staffStatus(existing) === 'invited'
          ? 'This person has already been invited. You can resend the invitation from their name.'
          : 'This person is already on your team.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    // Nobody knows this password; the invitation link sets the real one.
    const placeholder = await bcrypt.hash(
      randomBytes(32).toString('hex'),
      BCRYPT_ROUNDS,
    );
    const fields = {
      merchant_id: merchantId,
      email,
      password: placeholder,
      firstname: dto.first_name,
      lastname: dto.last_name,
      role: dto.role,
      roles: [UserRole.MERCHANT],
      status: UserStatus.ACTIVE,
      is_deactivated: false,
      invited_at: new Date(),
      invited_by: owner._id.toString(),
      invite_accepted_at: null,
    };

    // Someone removed earlier comes back as a fresh invitation.
    const member = existing
      ? await this.merchantUserModel.findByIdAndUpdate(
          existing._id,
          {
            $set: fields,
            $unset: { transaction_pin: 1, transaction_pin_attempts: 1 },
          },
          { new: true },
        )
      : await this.merchantUserModel.create(fields);
    if (!member) throw new NotFoundException('Staff member not found');

    await this.sendInvitation(member, merchant, owner);
    this.logger.log(
      `${owner.email} invited ${email} to merchant ${merchantId} as ${dto.role}`,
    );
    return this.toView(member, staffId);
  }

  async resendInvite(
    staffId: string,
    memberId: string,
  ): Promise<StaffMemberView> {
    const { staff: owner, merchant } = await this.ownerContext(
      staffId,
      'resend an invitation',
    );
    const member = await this.findMember(merchant, memberId);
    if (staffStatus(member) !== 'invited') {
      throw new CustomException(
        'This person has already joined; there is no invitation to resend.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    await this.sendInvitation(member, merchant, owner);
    return this.toView(member, staffId);
  }

  // ─── Change role ──────────────────────────────────────────────────────────

  async changeRole(
    staffId: string,
    memberId: string,
    dto: ChangeStaffRoleDto,
  ): Promise<StaffMemberView> {
    const { merchant } = await this.ownerContext(staffId, 'change roles');
    const member = await this.findMember(merchant, memberId);
    this.assertCanManage(staffId, member, 'change');
    if (member.role === dto.role) return this.toView(member, staffId);

    const updated = await this.merchantUserModel.findByIdAndUpdate(
      member._id,
      { $set: { role: dto.role } },
      { new: true },
    );
    if (!updated) throw new NotFoundException('Staff member not found');

    if (staffStatus(updated) === 'active') {
      this.notifications.notify({
        merchantId: merchant._id.toString(),
        staffId: memberId,
        type: MerchantNotificationType.ACCOUNT,
        title: 'Your role changed',
        message: `You are now ${this.article(dto.role)} ${ROLE_NAMES[dto.role]} at ${merchant.name}. What you can do in the app has changed with it.`,
      });
    }
    return this.toView(updated, staffId);
  }

  // ─── Remove ───────────────────────────────────────────────────────────────

  /** Deactivates the account and ends every session it has. */
  async remove(staffId: string, memberId: string): Promise<{ removed: true }> {
    const { staff: owner, merchant } = await this.ownerContext(
      staffId,
      'remove staff',
    );
    const member = await this.findMember(merchant, memberId);
    this.assertCanManage(staffId, member, 'remove');

    await this.merchantUserModel.updateOne(
      { _id: member._id },
      {
        $set: { is_deactivated: true },
        $unset: {
          password_reset_token_hash: 1,
          password_reset_expires_at: 1,
          transaction_pin: 1,
        },
      },
    );
    await Promise.all([
      this.refreshTokenService.revokeAllForUser(memberId),
      this.sessionService.revokeAllSessionsForUser(memberId),
      // Their phones can't sign back in by fingerprint either.
      this.deviceCredentialModel.updateMany(
        { staff_id: memberId, revoked_at: null },
        {
          $set: {
            revoked_at: new Date(),
            revoke_reason: 'removed from the team',
          },
        },
      ),
    ]);
    this.logger.log(
      `${owner.email} removed ${member.email} from merchant ${merchant._id.toString()}`,
    );
    return { removed: true };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async ownerContext(staffId: string, action: string) {
    const context = await this.merchantsService.getContext(staffId);
    assertRole(context.staff, CAN_MANAGE_STAFF, action);
    return context;
  }

  /** A current (not removed) member of this organisation, or 404. */
  private async findMember(
    merchant: MerchantDocument,
    memberId: string,
  ): Promise<MerchantUserDocument> {
    const member = Types.ObjectId.isValid(memberId)
      ? await this.merchantUserModel.findOne({
          _id: memberId,
          merchant_id: merchant._id.toString(),
          is_deactivated: false,
        })
      : null;
    if (!member) throw new NotFoundException('Staff member not found');
    return member;
  }

  /** Nobody changes or removes themselves, and an owner is never changed here. */
  private assertCanManage(
    staffId: string,
    member: MerchantUserDocument,
    verb: 'change' | 'remove',
  ): void {
    if (member._id.toString() === staffId) {
      throw new CustomException(
        verb === 'change'
          ? 'You can’t change your own role.'
          : 'You can’t remove yourself.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    if (member.role === MerchantRole.OWNER) {
      throw new CustomException(
        verb === 'change'
          ? 'An owner’s role can’t be changed here. Contact BridgePay support.'
          : 'An owner can’t be removed here. Contact BridgePay support.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
  }

  /**
   * Issues a fresh single-use link (the password-reset link, good for a
   * week) and emails it. In development the link is logged instead.
   */
  private async sendInvitation(
    member: MerchantUserDocument,
    merchant: MerchantDocument,
    owner: MerchantUserDocument,
  ): Promise<void> {
    const token = randomBytes(32).toString('hex');
    await this.merchantUserModel.updateOne(
      { _id: member._id },
      {
        $set: {
          invited_at: new Date(),
          password_reset_token_hash: createHash('sha256')
            .update(token)
            .digest('hex'),
          password_reset_expires_at: new Date(Date.now() + INVITE_TTL_MS),
        },
      },
    );

    // The https password page; email apps won't open the app's own links.
    const base = this.configService.get<string>(
      'MERCHANT_RESET_PAGE_URL',
      DEFAULT_RESET_PAGE_URL,
    );
    const link = `${base}?token=${token}&invite=1`;
    const env = this.configService.get<string>('NODE_ENV');
    if (env === 'development' || env === 'staging') {
      this.logger.log(
        `[DEV MODE] Skipping invitation email for ${member.email}. Link: ${link}`,
      );
      return;
    }

    const role = ROLE_NAMES[member.role];
    const inviter = `${owner.firstname} ${owner.lastname}`.trim();
    await this.mailService.sendMail({
      from: this.senderAddress(),
      to: member.email,
      subject: `You've been invited to ${merchant.name} on BridgePay`,
      text: `Hi ${member.firstname},\n\n${inviter} has added you to ${merchant.name} on BridgePay as ${this.article(member.role)} ${role}.\n\nOpen this link within 7 days to set your password, then sign in to the BridgePay Business app:\n\n${link}\n\nIf you weren't expecting this, you can ignore this email.`,
      html: `<p>Hi ${escapeHtml(member.firstname)},</p><p>${escapeHtml(inviter)} has added you to <strong>${escapeHtml(merchant.name)}</strong> on BridgePay as ${this.article(member.role)} ${role}.</p><p>Open this link within 7 days to set your password, then sign in to the BridgePay Business app:</p>${emailLink(link, 'Set your password')}<p>If you weren't expecting this, you can ignore this email.</p>`,
    });
  }

  private article(role: MerchantRole): string {
    return role === MerchantRole.ADMIN || role === MerchantRole.APPROVER
      ? 'an'
      : 'a';
  }

  private toView(
    s: Pick<
      MerchantUser,
      | 'email'
      | 'firstname'
      | 'lastname'
      | 'role'
      | 'invited_at'
      | 'invite_accepted_at'
    > & { _id: unknown },
    meId: string,
  ): StaffMemberView {
    const id = String(s._id);
    return {
      id,
      name: `${s.firstname} ${s.lastname}`.trim(),
      email: s.email,
      role: s.role,
      status: staffStatus(s),
      is_me: id === meId,
    };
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
