import { IdentityDuplicatesService } from '../../identity-duplicates/identity-duplicates.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { randomBytes } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ulid } from 'ulid';
import * as bcrypt from 'bcrypt';
import {
  AssistantInvite,
  AssistantInviteDocument,
  AssistantInviteStatus,
} from '../schemas/assistant-invite.schema';
import {
  Assistant,
  AssistantDocument,
} from '../schemas/assistant.schema';
import {
  RegistrationSession,
  RegistrationSessionDocument,
  RegistrationStep,
  IdentityType,
} from '../../auth/schemas/registration-session.schema';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { SubAccountResponse } from '@common/http/safehaven/resources/accounts/accounts.resource';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { NotificationMailService } from '../../notifications/services/notification-mail.service';
import { splitPhone, toE164 } from '../../../common/utils/phone.util';
import { signRegistrationSession } from '../../../common/utils/registration-session.util';

@Injectable()
export class AssistantRegistrationService {
  private readonly logger = new Logger(AssistantRegistrationService.name);
  private readonly BCRYPT_ROUNDS = 10;

  constructor(
    @InjectModel(AssistantInvite.name)
    private readonly inviteModel: Model<AssistantInviteDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    @InjectModel(RegistrationSession.name)
    private readonly sessionModel: Model<RegistrationSessionDocument>,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly notificationMailService: NotificationMailService,
    private readonly identityDuplicates: IdentityDuplicatesService,
  ) {}

  /** Same rule as RegistrationService: off only with the dev BVN bypass. */
  private checksDuplicates(): boolean {
    return !(
      isSafeHavenMocked(this.configService) &&
      this.configService.get<string>('BVN_BYPASS') === 'true'
    );
  }

  // ─── Step 1: Validate invite token ────────────────────────────────────────

  async verifyInvite(token: string): Promise<{
    sessionToken: string;
    email: string;
    firstname: string;
    lastname: string;
  }> {
    const invite = await this.inviteModel.findOne({
      token,
      status: AssistantInviteStatus.PENDING,
    });

    if (!invite || invite.expires_at < new Date()) {
      throw new AuthException(
        'This invite link is invalid or has expired. Please ask an admin to send a new invitation.',
        ErrorCodes.INVALID_TOKEN,
      );
    }

    const existing = await this.assistantModel.findOne({ email: invite.email });
    if (existing) {
      throw new AuthException(
        'An account with this email already exists.',
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    // Create a registration session at EMAIL_VERIFIED step — skipping email OTP
    // because the admin already verified the email address by sending the invite.
    const session = await this.sessionModel.findOneAndUpdate(
      { email: invite.email },
      {
        email: invite.email,
        email_otp: '',
        email_otp_expires_at: new Date(0),
        step: RegistrationStep.EMAIL_VERIFIED,
        // The identity steps check this BVN/NIN against assistants.
        is_assistant: true,
        identity_type: undefined,
        identity_number: undefined,
        entered_dob: undefined,
        safehaven_identity_id: undefined,
        verified_identity: undefined,
        expires_at: new Date(Date.now() + 60 * 60 * 1_000),
      },
      { upsert: true, new: true },
    );

    invite.status = AssistantInviteStatus.ACCEPTED;
    await invite.save();

    const sessionToken = signRegistrationSession(
      this.jwtService,
      this.configService,
      session.id as string,
      invite.email,
    );

    this.logger.log(
      `Assistant invite verified: ${invite.email} — session created`,
    );

    return {
      sessionToken,
      email: invite.email,
      firstname: invite.firstname,
      lastname: invite.lastname,
    };
  }

  // ─── Step 6: Complete assistant registration ───────────────────────────────

  async completeAssistantRegistration(
    session: RegistrationSessionDocument,
    password: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const {
      email,
      identity_type,
      identity_number,
      safehaven_identity_id,
    } = session;

    const identity = session.verified_identity!;

    // One payment-assistant account per BVN/NIN (and per phone on it).
    if (this.checksDuplicates()) {
      const attempt = {
        email,
        identityType: identity_type,
        identityNumber: identity_number ?? '',
      };
      await this.identityDuplicates.assertIdentityNumberFree('assistant', attempt);
      await this.identityDuplicates.assertPhoneFree('assistant', {
        ...attempt,
        phone: identity.phone,
      });
    }

    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    let finalPhone = identity.phone;
    if (!isProd && !finalPhone) {
      finalPhone = '+2348000000000';
      this.logger.log(
        `[DEV/STAGING] Using dummy phone for assistant ${email}`,
      );
    }

    const hashedPassword = await bcrypt.hash(password, this.BCRYPT_ROUNDS);

    const assistant = (await this.assistantModel.create({
      email,
      password: hashedPassword,
      firstname: identity.firstName,
      middlename: identity.middleName,
      lastname: identity.lastName,
      dob: this.formatDob(identity.dob),
      gender: identity.gender ?? null,
      phone: splitPhone(finalPhone),
      identity_type,
      identity_number,
      safehaven_identity_id,
      roles: [UserRole.PAYMENT_ASSISTANT],
      status: UserStatus.ACTIVE,
      is_verified: true,
      is_email_verified: true,
      last_login: new Date(),
    })) as AssistantDocument;

    const assistantId = assistant._id.toString();
    void this.identityDuplicates.remember('assistant', identity_number);

    // Provision SafeHaven sub-account (non-fatal: account still created if this fails)
    const reference = ulid();
    let provisionedAccountNumber: string | null = null;
    try {
      const result = await this.provisionSubAccount({
        assistantId,
        email,
        phone: finalPhone,
        identityType: identity_type!,
        identityNumber: identity_number!,
        identityId: safehaven_identity_id!,
        reference,
      });

      await this.assistantModel.updateOne(
        { _id: assistantId },
        {
          $set: {
            safehaven_id: result.safehavenId,
            account_number: result.accountNumber,
            bank: 'Safe Haven MFB',
          },
        },
      );
      provisionedAccountNumber = result.accountNumber;
    } catch (err) {
      this.logger.error(
        `Sub-account provisioning failed for assistant ${assistantId} — account still created`,
        err,
      );
    }

    await this.sessionModel.deleteOne({ _id: session._id });

    const sessionId = await this.sessionService.createSession(
      assistantId,
      ipAddress ?? 'unknown',
      userAgent ?? 'unknown',
    );

    const accessToken = this.jwtService.sign({
      sub: assistantId,
      email,
      roles: [UserRole.PAYMENT_ASSISTANT],
      sid: sessionId,
    });

    const refreshToken = await this.refreshTokenService.createRefreshToken(
      assistantId,
      sessionId,
    );

    this.logger.log(`Assistant registration complete: ${email} (${assistantId})`);

    // Send welcome email (non-fatal)
    this.notificationMailService
      .sendAssistantWelcomeEmail(email, identity.firstName, provisionedAccountNumber, 'Safe Haven MFB')
      .catch((err) => this.logger.error(`Failed to send welcome email to assistant ${email}`, err));

    return {
      accessToken,
      refreshToken,
      user: {
        id: assistantId,
        email: assistant.email,
        firstname: assistant.firstname,
        lastname: assistant.lastname,
      },
    };
  }

  // ─── Private helpers ───────────────────────────────────────────────────────

  private async provisionSubAccount(params: {
    assistantId: string;
    email: string;
    phone: string;
    identityType: IdentityType;
    identityNumber: string;
    identityId: string;
    reference: string;
  }): Promise<{ accountNumber: string; safehavenId: string | null }> {
    const {
      assistantId,
      email,
      phone,
      identityType,
      identityNumber,
      identityId,
      reference,
    } = params;

    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const e164Phone = toE164(phone);

    const subAccountPayload = isProd
      ? {
          ...(e164Phone ? { phoneNumber: e164Phone } : {}),
          emailAddress: email,
          externalReference: reference,
          identityId,
          identityType: 'vID' as const,
          autoSweep: false,
        }
      : {
          ...(e164Phone ? { phoneNumber: e164Phone } : {}),
          emailAddress: email,
          externalReference: reference,
          identityId,
          identityType,
          identityNumber,
        };

    let response: SubAccountResponse | null = null;
    let outcome: 'success' | 'failed' = 'failed';
    let apiError: unknown = null;

    try {
      response = await this.safeHavenService
        .accounts()
        .createSubAccount(subAccountPayload);
      outcome = 'success';
    } catch (err) {
      apiError = err;
    } finally {
      this.safeHavenAuditLog.log({
        user_id: assistantId,
        operation_type: SafeHavenOperationType.SUBACCOUNT_CREATE,
        request_payload: subAccountPayload as Record<string, unknown>,
        raw_response: (response ?? undefined) as Record<string, unknown> | undefined,
        outcome,
        error_message: apiError instanceof Error ? apiError.message : null,
        reference,
      });
    }

    if (apiError) {
      if (apiError instanceof Error) throw apiError;
      throw new Error(JSON.stringify(apiError));
    }

    if (!response!.accountNumber) {
      throw new Error('SafeHaven did not return an account number for the assistant sub-account');
    }

    return {
      accountNumber: response!.accountNumber,
      safehavenId: response!._id ?? null,
    };
  }

  private formatDob(dob: string): string {
    if (!dob) return '';
    const cleaned = dob.replace(/\//g, '-');
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      const [year, month, day] = cleaned.split('-');
      return `${day}-${month}-${year}`;
    }
    return cleaned;
  }

  static generateToken(): string {
    return randomBytes(32).toString('hex');
  }
}
