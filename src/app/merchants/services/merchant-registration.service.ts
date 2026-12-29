import {
  IdentityLookupLimitsService,
  type LookupTicket,
} from '../../identity-duplicates/identity-lookup-limits.service';
import { IdentityDuplicatesService } from '../../identity-duplicates/identity-duplicates.service';
import { genderFromIdentityResponse } from '@common/utils/gender.util';
import * as bcrypt from 'bcrypt';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { ulid } from 'ulid';
import { AuthException } from '@common/exceptions/auth.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  SafeHavenRefusedError,
  type SubAccountResponse,
} from '@common/http/safehaven/resources/accounts/accounts.resource';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { OtpService } from '../../auth/services/otp.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import {
  AccountType,
  IdentityType,
  RegistrationSession,
  RegistrationSessionDocument,
  RegistrationStep,
  VerifiedIdentity,
} from '../../auth/schemas/registration-session.schema';
import {
  Merchant,
  MerchantDocument,
  MerchantPhone,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import {
  DEFAULT_PURPOSE_NAME,
  Purpose,
  PurposeDocument,
} from '../schemas/purpose.schema';
import { CompleteMerchantRegistrationDto } from '../dtos/merchant-registration.dto';
import { isSafeHavenMocked } from '../safehaven-mock';
import { ReferralService } from '../../referral/services/referral.service';
import { resolveAddress } from '@app/locations/address-places';
import { toE164 } from '../../../common/utils/phone.util';
import { signRegistrationSession } from '../../../common/utils/registration-session.util';

/** The record SafeHaven's sandbox returns, used when it is mocked in dev. */
/**
 * SafeHaven accepted the request and gave the account an id, but no account
 * number (yet). The account exists: look it up by id, never create another.
 */
export class AccountWithoutNumberError extends ProviderException {
  constructor(
    readonly safehavenId: string,
    providerMessage: string | null,
  ) {
    super(
      `SafeHaven created the account (id ${safehavenId}) but sent no account number${providerMessage ? `: "${providerMessage}"` : ''}`,
      ErrorCodes.PROVIDER_INVALID_RESPONSE,
      'safehaven',
      'accounts',
      { safehaven_id: safehavenId },
    );
  }
}

/**
 * SafeHaven said yes but sent neither an account number nor an account id.
 * It may still have made an account, so automatic retries stop here: a
 * person reads SafeHaven's reply in the audit log and checks with SafeHaven
 * before anyone asks again.
 */
export class NoAccountNumberError extends ProviderException {
  constructor(providerMessage: string | null) {
    super(
      `SafeHaven accepted the request but sent no account number or account id${providerMessage ? `: "${providerMessage}"` : ''}. Check with SafeHaven before retrying: it may have created the account.`,
      ErrorCodes.PROVIDER_INVALID_RESPONSE,
      'safehaven',
      'accounts.createCorporateSubAccount',
    );
  }
}

/** Automatic tries at opening a collection account (sign-up counts as one). */
export const MAX_AUTO_PROVISION_ATTEMPTS = 12;
/** How long one try holds the claim; also the gap an admin retry needs. */
const PROVISION_CLAIM_MS = 60_000;

/** 10 minutes after the first try, doubling, at most 6 hours. */
export function retryDelayMs(attempts: number): number {
  const minutes = 10 * 2 ** Math.max(0, attempts - 1);
  return Math.min(minutes, 360) * 60_000;
}

/**
 * SafeHaven (or our own checks) said no for good: the same details will be
 * refused again, so only a person retries, after fixing them.
 */
function isRefusal(err: unknown): boolean {
  return (
    err instanceof NoAccountNumberError ||
    err instanceof SafeHavenRefusedError ||
    err instanceof ValidationException ||
    (err instanceof BadRequestException &&
      !(err instanceof AccountWithoutNumberError))
  );
}

/** SafeHaven's refusal message in a reply that carries no account, if any. */
function refusalIn(reply: Record<string, unknown> | null): string | null {
  if (!reply || reply.accountNumber || reply._id) return null;
  const inner = reply.safehavenReply as { message?: unknown } | undefined;
  const message = reply.message ?? inner?.message ?? reply.providerMessage;
  return typeof message === 'string' ? message : null;
}

/** SafeHaven's reply without identity numbers or contact details. */
function redactPersonalData(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactPersonalData);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = /bvn|nin|identity|phone|email|dob|birth|address|otp/i.test(k)
      ? '[hidden]'
      : redactPersonalData(v);
  }
  return out;
}

function describeError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return message.slice(0, 500);
}

/** Wrong email-code guesses allowed before the code is voided. */
const EMAIL_OTP_MAX_ATTEMPTS = 5;

const MOCK_IDENTITY: VerifiedIdentity = {
  firstName: 'JOHN',
  middleName: '',
  lastName: 'DOE',
  dob: '1990-01-01',
  phone: '+2348012345678',
  gender: 'MALE',
  address: {
    street: '1 Test Street',
    city: 'Ikeja',
    lga: 'Ikeja',
    state: 'Lagos',
  },
};

/** What the merchant app shows on its "Confirm the director's details" step. */
export interface DirectorPreview {
  firstName: string;
  middleName: string;
  lastName: string;
  /** DD/MM/YYYY */
  dateOfBirth: string;
  gender: 'male' | 'female' | null;
  /** Local 11-digit form (0XXXXXXXXXX), or '' when the record has no phone. */
  phone: string;
  address: { state: string; lga: string; city: string; street: string };
}

/**
 * Multi-step organisation registration. Reuses the consumer flow's
 * `RegistrationSession` (and its guard/token) but differs where SafeHaven's
 * corporate sub-account differs from the individual one: the person being
 * verified is a *director* of the organisation, no date of birth is typed,
 * and completion takes the organisation's details (CAC RC/BN number) instead
 * of just a password.
 */
@Injectable()
export class MerchantRegistrationService {
  private readonly logger = new Logger(MerchantRegistrationService.name);
  private readonly BCRYPT_ROUNDS = 10;

  constructor(
    private readonly referrals: ReferralService,
    @InjectModel(RegistrationSession.name)
    private readonly sessionModel: Model<RegistrationSessionDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly otpService: OtpService,
    private readonly sessionService: SessionService,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly identityDuplicates: IdentityDuplicatesService,
    private readonly lookupLimits: IdentityLookupLimitsService,
  ) {}

  /**
   * One business account per BVN/NIN (personal and assistant accounts are
   * separate). Off only with the dev BVN bypass, where everyone shares a
   * test identity.
   */
  private checksDuplicates(): boolean {
    return !this.isBvnBypassEnabled();
  }

  // ─── Step 1: Initiate email verification ──────────────────────────────────

  /**
   * Creates (or resets) a registration session and emails a 6-digit OTP.
   * Calling it again for the same email resends the OTP and clears any
   * identity progress.
   */
  async initiateEmailVerification(email: string): Promise<void> {
    const existing = await this.merchantUserModel.findOne({ email });
    if (existing) {
      throw new ValidationException(
        'An account with this email already exists.',
        { email: ['This email address is already registered.'] },
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const otp = this.otpService.generate();

    await this.sessionModel.findOneAndUpdate(
      { email },
      {
        email,
        email_otp: otp,
        email_otp_expires_at: this.otpService.expiresAt(),
        email_otp_attempts: 0,
        step: RegistrationStep.EMAIL_OTP_PENDING,
        account_type: AccountType.BUSINESS,
        identity_type: undefined,
        identity_number: undefined,
        entered_dob: undefined,
        safehaven_identity_id: undefined,
        verified_identity: undefined,
        expires_at: new Date(Date.now() + 60 * 60 * 1_000),
      },
      { upsert: true, new: true },
    );

    await this.otpService.sendEmailVerification(email, otp);
    this.logger.log(`Merchant registration initiated. OTP sent to ${email}.`);
  }

  // ─── Step 2: Verify email OTP ─────────────────────────────────────────────

  /** @returns the short-lived `sessionToken` used as Bearer for steps 3–5. */
  async verifyEmail(
    email: string,
    otp: string,
  ): Promise<{ sessionToken: string }> {
    const session = await this.sessionModel.findOne({ email });

    if (!session) {
      throw new AuthException(
        'No pending registration found for this email. Please start again.',
        ErrorCodes.INVALID_TOKEN,
      );
    }
    if (session.step > RegistrationStep.EMAIL_OTP_PENDING) {
      throw new AuthException(
        'Email is already verified. Proceed to the next step.',
        ErrorCodes.INVALID_TOKEN,
      );
    }
    if (this.otpService.isExpired(session.email_otp_expires_at)) {
      throw new AuthException(
        'This code has expired. Please request a new one.',
        ErrorCodes.TOKEN_EXPIRED,
      );
    }
    if (!session.email_otp) {
      throw new AuthException(
        'Too many wrong attempts. Please request a new code.',
        ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      );
    }
    if (session.email_otp !== otp) {
      // A 6-digit code must not be guessable: void it after a few misses so
      // an attacker rotating IPs past the throttle still gets nowhere.
      const attempts = (session.email_otp_attempts ?? 0) + 1;
      const exhausted = attempts >= EMAIL_OTP_MAX_ATTEMPTS;
      await this.sessionModel.updateOne(
        { _id: session._id },
        exhausted
          ? { $set: { email_otp: '', email_otp_attempts: attempts } }
          : { $set: { email_otp_attempts: attempts } },
      );
      throw new AuthException(
        exhausted
          ? 'Too many wrong attempts. Please request a new code.'
          : 'That code didn’t match. Check your email and try again.',
        exhausted
          ? ErrorCodes.OTP_ATTEMPTS_EXCEEDED
          : ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    session.step = RegistrationStep.EMAIL_VERIFIED;
    session.email_otp = '';
    session.email_otp_attempts = 0;
    await session.save();

    this.logger.log(`Merchant email verified for ${email}`);
    return {
      sessionToken: signRegistrationSession(
        this.jwtService,
        this.configService,
        session.id as string,
        email,
      ),
    };
  }

  // ─── Step 3: Submit the director's identity ───────────────────────────────

  /**
   * SafeHaven identity initiation for the director: looks up the BVN/NIN
   * and texts an OTP to the phone linked to it. Re-submitting triggers a
   * fresh OTP.
   */
  async submitIdentity(
    session: RegistrationSessionDocument,
    identityType: IdentityType,
    identityNumber: string,
    ip?: string | null,
  ): Promise<{ providerMessage?: string }> {
    const debitAccount =
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT') ?? '';

    // Before SafeHaven is asked (and charges us for the check).
    if (this.checksDuplicates()) {
      await this.identityDuplicates.assertIdentityNumberFree('business', {
        email: session.email,
        identityType,
        identityNumber,
      });
    }

    let identityId: string;
    let providerMessage: string | undefined;
    // A paid lookup: count it (session, email, number, IP, daily total), or
    // refuse when a limit is reached. Before the try so the refusal isn't
    // re-wrapped as a SafeHaven error.
    const ticket: LookupTicket | null = this.isBvnBypassEnabled()
      ? null
      : await this.lookupLimits.reserveForSession(session, {
          kind: 'business',
          email: session.email,
          identityNumber,
          ip,
        });

    try {
      if (this.isBvnBypassEnabled()) {
        this.logger.log(`[BYPASS] Using test identity ID for ${session.email}`);
        identityId = this.configService.get<string>(
          'SAFEHAVEN_TEST_IDENTITY_ID',
        )!;
      } else {
        const record = await this.safeHavenService.identity().initiate({
          type: identityType,
          number: identityNumber,
          debitAccountNumber: debitAccount,
          async: false,
        });
        providerMessage = record.providerMessage;

        this.safeHavenAuditLog.log({
          operation_type: SafeHavenOperationType.IDENTITY_INITIATE,
          request_payload: {
            type: identityType,
            number: identityNumber,
            debitAccountNumber: debitAccount,
            async: false,
          },
          raw_response: record,
          outcome:
            !record.status || record.status === 'SUCCESS'
              ? 'success'
              : 'failed',
          reference: record._id ?? null,
        });

        // SafeHaven returns FAILED both when the per-check debit fails and
        // when the upstream lookup fails; the debit code tells them apart.
        if (record.status && record.status !== 'SUCCESS') {
          const debitOk =
            record.debitResponsCode === 200 ||
            record.debitResponsCode === '200';
          // Not charged: the lookup doesn't count against them.
          if (!debitOk && ticket) await this.lookupLimits.releaseForSession(session, ticket);
          this.logger.error(
            `SafeHaven identity initiation failed for ${session.email}: status=${record.status} debit=${record.debitResponsCode ?? 'N/A'} ${record.debitMessage ?? ''}`,
          );
          throw new ProviderException(
            debitOk
              ? 'Identity record could not be retrieved. Please check the BVN/NIN and try again.'
              : `Identity verification could not be charged: ${record.debitMessage ?? 'please contact support'}`,
            ErrorCodes.PROVIDER_ERROR,
            'safehaven',
            'identity.initiate',
          );
        }

        identityId = record._id;
      }
    } catch (error) {
      if (error instanceof ProviderException) throw error;
      if (error instanceof HttpException) {
        throw new ProviderException(
          `Identity verification failed: ${error.message}`,
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'identity.initiate',
        );
      }
      this.logger.error(
        `SafeHaven identity initiation failed for ${session.email}`,
        error,
      );
      throw new ProviderException(
        'Identity verification could not be initiated. Please check the details and try again.',
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'identity.initiate',
      );
    }

    session.account_type = AccountType.BUSINESS;
    session.identity_type = identityType;
    session.identity_number = identityNumber;
    session.safehaven_identity_id = identityId;
    session.verified_identity = undefined;
    session.step = RegistrationStep.IDENTITY_SUBMITTED;
    session.identity_otp_failures = 0;
    await session.save();

    this.logger.log(`Director identity submitted for ${session.email}`);
    return { providerMessage };
  }

  // ─── Step 4: Verify the director's OTP ────────────────────────────────────

  /**
   * Validates the OTP SafeHaven sent to the BVN/NIN phone and stores the
   * record. Unlike the consumer flow there is no typed DOB to compare: the
   * OTP is the proof, and SafeHaven's record is what the account is opened
   * with.
   */
  async verifyIdentityOtp(
    session: RegistrationSessionDocument,
    otp: string,
  ): Promise<DirectorPreview> {
    this.lookupLimits.assertCodeAttemptsLeft(session);
    const bypass =
      this.isBvnBypassEnabled() && (otp === '123456' || otp === '000000');
    if (bypass && this.isSafeHavenMocked()) {
      // No SafeHaven credentials in dev: return the record the sandbox would.
      this.logger.log(
        `[MOCK] Identity validated for ${session.email} without SafeHaven`,
      );
      return this.storeVerifiedIdentity(session, { ...MOCK_IDENTITY });
    }

    let identity: VerifiedIdentity;

    try {
      const record = await this.safeHavenService.identity().validate({
        identityId: session.safehaven_identity_id!,
        type: session.identity_type!,
        otp: bypass ? '123456' : otp,
      });

      this.safeHavenAuditLog.log({
        operation_type: SafeHavenOperationType.IDENTITY_VALIDATE,
        request_payload: {
          identityId: session.safehaven_identity_id,
          type: session.identity_type,
        },
        raw_response: record,
        outcome: 'success',
        reference: session.safehaven_identity_id ?? null,
      });

      const p = record.providerResponse;
      const firstName =
        record.firstName || p?.firstName || (bypass ? 'JOHN' : '');
      const lastName = record.lastName || p?.lastName || (bypass ? 'DOE' : '');
      if (!firstName || !lastName) {
        this.logger.error(
          `SafeHaven returned incomplete identity data for ${session.email}: ${JSON.stringify(record)}`,
        );
        throw new ProviderException(
          'Identity verification succeeded, but the name details could not be retrieved. Please contact support.',
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'identity.validate',
        );
      }

      const rawDob = record.dateOfBirth || p?.dateOfBirth || '';

      identity = {
        firstName,
        middleName: record.middleName || p?.middleName || '',
        lastName,
        dob: this.normaliseDob(rawDob),
        phone: record.phoneNumber || p?.phoneNumber || p?.phoneNumber1 || '',
        gender: genderFromIdentityResponse(record),
        address: {
          street:
            record.residentialAddress ||
            p?.residentialAddress ||
            record.residenceAddressLine1 ||
            p?.residenceAddressLine1 ||
            '',
          city: record.residenceTown || p?.residenceTown || '',
          lga:
            record.lgaOfResidence ||
            p?.lgaOfResidence ||
            record.residenceLGAName ||
            p?.residenceLGAName ||
            '',
          state:
            record.stateOfResidence ||
            p?.stateOfResidence ||
            record.residenceStateName ||
            p?.residenceStateName ||
            '',
        },
      };
    } catch (error) {
      const tooMany = await this.lookupLimits.recordCodeFailure(session);
      if (tooMany) throw tooMany;
      if (error instanceof ProviderException) throw error;
      if (error instanceof HttpException) {
        throw new ProviderException(
          `Identity OTP verification failed: ${error.message}`,
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'identity.validate',
        );
      }
      this.logger.error(
        `SafeHaven identity validation failed for ${session.email}`,
        error,
      );
      throw new AuthException(
        'That code didn’t match. Check your messages and try again.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    return this.storeVerifiedIdentity(session, identity);
  }

  private async storeVerifiedIdentity(
    session: RegistrationSessionDocument,
    identity: VerifiedIdentity,
  ): Promise<DirectorPreview> {
    // The same director with their other ID: the phone on the record.
    if (this.checksDuplicates()) {
      await this.identityDuplicates.assertPhoneFree('business', {
        email: session.email,
        identityType: session.identity_type,
        identityNumber: session.identity_number ?? '',
        phone: identity.phone,
      });
    }
    session.verified_identity = identity;
    session.step = RegistrationStep.IDENTITY_VERIFIED;
    await session.save();

    this.logger.log(`Director identity verified for ${session.email}`);
    return this.toPreview(identity);
  }

  /** Step 4 again, for a client that reloads the confirm screen. */
  previewIdentity(session: RegistrationSessionDocument): DirectorPreview {
    return this.toPreview(session.verified_identity!);
  }

  // ─── Step 5: Complete registration ───────────────────────────────────────

  /**
   * Creates the organisation, its owner (the verified director), the
   * default General purpose and the SafeHaven corporate sub-account, then
   * signs the owner in. The sub-account is provisioned best-effort: a
   * SafeHaven outage must not lose a sign-up, and ops can retry it.
   */
  async completeRegistration(
    session: RegistrationSessionDocument,
    dto: CompleteMerchantRegistrationDto,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const { email, identity_type, identity_number, safehaven_identity_id } =
      session;
    const identity = session.verified_identity!;
    const registrationNumber =
      dto.organisation.registration_number.toUpperCase();

    // Again right before the account is made, so two racing sign-ups with
    // one BVN/NIN can't both get through.
    if (this.checksDuplicates()) {
      const attempt = {
        email,
        identityType: identity_type,
        identityNumber: identity_number ?? '',
      };
      await this.identityDuplicates.assertIdentityNumberFree('business', attempt);
      await this.identityDuplicates.assertPhoneFree('business', {
        ...attempt,
        phone: identity.phone,
      });
    }

    const [emailTaken, registrationTaken] = await Promise.all([
      this.merchantUserModel.exists({ email }),
      this.merchantModel.exists({ registration_number: registrationNumber }),
    ]);
    if (emailTaken) {
      throw new ValidationException(
        'An account with this email already exists.',
        { email: ['This email address is already registered.'] },
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }
    if (registrationTaken) {
      throw new ValidationException(
        'An organisation with this CAC number is already registered.',
        {
          registration_number: [
            'This CAC number is already registered. Sign in instead, or contact support.',
          ],
        },
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const hashedPassword = await bcrypt.hash(dto.password, this.BCRYPT_ROUNDS);
    const merchantId = new Types.ObjectId();
    // Saved with the organisation, so a later retry sends SafeHaven the same
    // externalReference and can't open a second account.
    const reference = ulid();

    const owner = await this.merchantUserModel.create({
      merchant_id: merchantId.toString(),
      email,
      password: hashedPassword,
      firstname: identity.firstName,
      middlename: identity.middleName,
      lastname: identity.lastName,
      dob: this.formatDobLegacy(identity.dob),
      gender: identity.gender ?? null,
      phone: identity.phone ? this.parsePhone(identity.phone) : undefined,
      identity_type,
      identity_number,
      safehaven_identity_id,
      role: MerchantRole.OWNER,
      roles: [UserRole.MERCHANT],
      status: UserStatus.ACTIVE,
      last_login: new Date(),
      ip_addresses: ipAddress ? [ipAddress] : [],
    });
    const ownerId = owner._id.toString();

    let merchant: MerchantDocument;
    try {
      merchant = await this.merchantModel.create({
        _id: merchantId,
        name: dto.organisation.name.trim(),
        type: dto.organisation.type,
        type_detail: dto.organisation.type_detail,
        registration_number: registrationNumber,
        address: this.organisationAddress(dto.organisation.address),
        email,
        phone: this.parsePhone(dto.phone),
        owner_id: ownerId,
        status: MerchantStatus.PENDING_APPROVAL,
        account_reference: reference,
      });
      await this.purposeModel.create({
        merchant_id: merchantId.toString(),
        name: DEFAULT_PURPOSE_NAME,
        icon: 'chart',
        color: 'purple',
        is_default: true,
      });
    } catch (err) {
      // Keep the collections consistent: no orphan staff without an organisation.
      await this.merchantUserModel
        .deleteOne({ _id: owner._id })
        .catch(() => {});
      await this.purposeModel
        .deleteMany({ merchant_id: merchantId.toString() })
        .catch(() => {});
      throw err;
    }

    void this.identityDuplicates.remember('business', identity_number);

    // Its own referral code, and who referred it (if a code was given).
    await this.referrals.setupMerchantReferral(
      merchantId.toString(),
      dto.referral_code,
    );

    // SafeHaven corporate sub-account (best-effort; retried by
    // retryMissingCollectionAccounts if this fails).
    let accountNumber: string | null = null;
    try {
      const result = await this.provisionCorporateSubAccount({
        merchantId: merchantId.toString(),
        ownerId,
        email,
        phone: dto.phone,
        registrationNumber,
        identityType: identity_type!,
        identityNumber: identity_number!,
        identityId: safehaven_identity_id!,
        reference,
      });
      accountNumber = result.accountNumber;
      await this.merchantModel.updateOne(
        { _id: merchantId },
        {
          $set: {
            safehaven_id: result.safehavenId,
            account_number: result.accountNumber,
            account_name: result.accountName,
            account_provision_attempts: 1,
            account_provision_attempted_at: new Date(),
            account_provision_error: null,
          },
        },
      );
    } catch (err) {
      this.logger.error(
        `Corporate sub-account provisioning failed for merchant ${merchantId.toString()} — organisation still created`,
        err,
      );
      await this.merchantModel
        .updateOne(
          { _id: merchantId },
          {
            $set: {
              // A refusal won't change by asking again with the same details.
              account_provision_attempts: isRefusal(err)
                ? MAX_AUTO_PROVISION_ATTEMPTS
                : 1,
              account_provision_attempted_at: new Date(),
              account_provision_error: describeError(err),
              ...(err instanceof AccountWithoutNumberError
                ? { safehaven_id: err.safehavenId }
                : {}),
            },
          },
        )
        .catch(() => {});
    }

    await this.sessionModel.deleteOne({ _id: session._id });

    const sessionId = await this.sessionService.createSession(
      ownerId,
      ipAddress ?? 'unknown',
      userAgent ?? 'unknown',
    );
    const accessToken = this.jwtService.sign({
      sub: ownerId,
      email,
      roles: [UserRole.MERCHANT],
      sid: sessionId,
    });
    const refreshToken = await this.refreshTokenService.createRefreshToken(
      ownerId,
      sessionId,
    );

    this.logger.log(
      `Merchant registration complete: ${merchant.name} (${merchantId.toString()}) by ${email}`,
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: ownerId,
        email,
        firstname: owner.firstname,
        lastname: owner.lastname,
        role: owner.role,
      },
      merchant: {
        id: merchantId.toString(),
        name: merchant.name,
        status: merchant.status,
        type: merchant.type,
        account_number: accountNumber,
      },
    };
  }

  // ─── Collection account retries ───────────────────────────────────────────

  /**
   * Organisations whose collection account SafeHaven didn't open at
   * sign-up: ask again, backing off from 10 minutes to 6 hours between
   * tries, for up to MAX_AUTO_PROVISION_ATTEMPTS. After that only an admin
   * retry (provisionCollectionAccount) asks again, so a request SafeHaven
   * keeps rejecting doesn't run forever.
   */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async retryMissingCollectionAccounts(now = new Date()): Promise<number> {
    if (this.isSafeHavenMocked()) return 0;
    const waiting = await this.merchantModel
      .find({
        account_number: null,
        status: {
          $in: [
            MerchantStatus.PENDING_APPROVAL,
            MerchantStatus.ACTIVE,
            MerchantStatus.UNDER_REVIEW,
          ],
        },
        account_provision_attempts: { $lt: MAX_AUTO_PROVISION_ATTEMPTS },
      })
      .select('_id account_provision_attempts account_provision_attempted_at')
      .limit(50)
      .lean();

    let opened = 0;
    for (const m of waiting) {
      const last = m.account_provision_attempted_at;
      const due = last
        ? last.getTime() + retryDelayMs(m.account_provision_attempts ?? 0)
        : 0;
      if (due > now.getTime()) continue;
      try {
        await this.provisionCollectionAccount(m._id.toString(), now);
        opened += 1;
      } catch (err) {
        if (err instanceof ConflictException) continue;
        this.logger.warn(
          `Collection account retry failed for merchant ${m._id.toString()}: ${describeError(err)}`,
        );
      }
    }
    return opened;
  }

  /**
   * Why an organisation has no account number yet: what the retry job will
   * do next and every request sent to SafeHaven for it, with SafeHaven's
   * answer. For the admin organisation page.
   */
  async getCollectionAccountStatus(merchantId: string, now = new Date()) {
    const merchant = await this.merchantModel.findById(merchantId).lean();
    if (!merchant) throw new NotFoundException('Organisation not found');

    const history = (
      await this.safeHavenAuditLog.recent(
        merchant.owner_id,
        SafeHavenOperationType.SUBACCOUNT_CREATE,
      )
    ).map((h) => {
      const refusal = refusalIn(h.raw_response);
      return {
        at: h.created_at,
        // Older records logged SafeHaven's HTTP-200 refusals as successes.
        outcome:
          refusal !== null && h.outcome === 'success' ? 'refused' : h.outcome,
        error: h.error_message ?? refusal,
        environment: h.environment,
        account_number:
          typeof h.raw_response?.accountNumber === 'string'
            ? h.raw_response.accountNumber
            : null,
        reply: h.raw_response ? redactPersonalData(h.raw_response) : null,
      };
    });

    const attempts = merchant.account_provision_attempts ?? 0;
    const last = merchant.account_provision_attempted_at ?? null;
    const closed = ![
      MerchantStatus.PENDING_APPROVAL,
      MerchantStatus.ACTIVE,
      MerchantStatus.UNDER_REVIEW,
    ].includes(merchant.status);

    let state: 'ready' | 'retrying' | 'needs_attention';
    let nextRetryAt: Date | null = null;
    if (merchant.account_number) {
      state = 'ready';
    } else if (closed || attempts >= MAX_AUTO_PROVISION_ATTEMPTS) {
      state = 'needs_attention';
    } else {
      state = 'retrying';
      const due = last
        ? last.getTime() + retryDelayMs(attempts)
        : now.getTime();
      // The job runs every 10 minutes, so it picks the try up by then.
      nextRetryAt = new Date(Math.max(due, now.getTime()));
    }

    return {
      state,
      account_number: merchant.account_number ?? null,
      account_name: merchant.account_name ?? null,
      bank: merchant.bank,
      /** Set when SafeHaven created the account: retries look it up by this. */
      safehaven_id: merchant.safehaven_id ?? null,
      /** Every account id SafeHaven replied with. More than one means
       *  duplicates were created: ask SafeHaven to close all but safehaven_id. */
      safehaven_account_ids: [
        ...new Set(
          history
            .map((h) =>
              h.outcome === 'success' &&
              h.reply &&
              typeof (h.reply as { _id?: unknown })._id === 'string'
                ? (h.reply as { _id: string })._id
                : null,
            )
            .filter((x): x is string => !!x),
        ),
      ],
      attempts,
      max_automatic_attempts: MAX_AUTO_PROVISION_ATTEMPTS,
      last_attempt_at: last,
      next_retry_at: nextRetryAt,
      // Organisations that failed before retries existed have no saved
      // error; SafeHaven's answer is still in the history.
      last_error:
        merchant.account_provision_error ??
        (merchant.account_number
          ? null
          : (history.find((h) => h.error)?.error ?? null)),
      history,
    };
  }

  /**
   * Ask SafeHaven for the organisation's collection account now. Used by the
   * retry job and the admin "retry" action. Throws SafeHaven's error, which
   * is also saved on the organisation as account_provision_error.
   */
  async provisionCollectionAccount(
    merchantId: string,
    now = new Date(),
  ): Promise<{ account_number: string; account_name: string | null }> {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant) throw new NotFoundException('Organisation not found');
    if (merchant.account_number) {
      return {
        account_number: merchant.account_number,
        account_name: merchant.account_name,
      };
    }

    // Claim the try, so the job and an admin can't ask SafeHaven twice at once.
    const claimed = await this.merchantModel.updateOne(
      {
        _id: merchant._id,
        account_number: null,
        $or: [
          { account_provision_attempted_at: null },
          {
            account_provision_attempted_at: {
              $lt: new Date(now.getTime() - PROVISION_CLAIM_MS),
            },
          },
        ],
      },
      {
        $set: { account_provision_attempted_at: now },
        $inc: { account_provision_attempts: 1 },
      },
    );
    if (claimed.modifiedCount !== 1) {
      throw new ConflictException(
        'An account request for this organisation was sent less than a minute ago. Try again shortly.',
      );
    }

    // SafeHaven already created it: read the number, never create another.
    // Organisations that failed before safehaven_id was kept on a reply
    // without a number still have SafeHaven's id in the audit log.
    const existingId =
      merchant.safehaven_id ?? (await this.accountIdFromEarlierReply(merchant));
    if (existingId) {
      if (!merchant.safehaven_id) {
        await this.merchantModel.updateOne(
          { _id: merchant._id },
          { $set: { safehaven_id: existingId } },
        );
      }
      return this.readExistingAccount(merchant, existingId);
    }

    const owner = await this.merchantUserModel
      .findById(merchant.owner_id)
      .select('+identity_number');
    const reference = merchant.account_reference ?? ulid();
    try {
      if (
        !owner?.identity_type ||
        !owner.identity_number ||
        !owner.safehaven_identity_id
      ) {
        throw new ValidationException(
          'The Super Admin has no verified identity on record, so SafeHaven cannot open the account.',
          { owner: ['No verified BVN/NIN record for the Super Admin.'] },
        );
      }
      const result = await this.provisionCorporateSubAccount({
        merchantId,
        ownerId: owner._id.toString(),
        email: merchant.email,
        phone: merchant.phone
          ? `${merchant.phone.phone_country_code}${merchant.phone.phone_number}`
          : '',
        registrationNumber: merchant.registration_number,
        identityType: owner.identity_type,
        identityNumber: owner.identity_number,
        identityId: owner.safehaven_identity_id,
        reference,
      });
      await this.merchantModel.updateOne(
        { _id: merchant._id },
        {
          $set: {
            safehaven_id: result.safehavenId,
            account_number: result.accountNumber,
            account_name: result.accountName,
            account_reference: reference,
            account_provision_error: null,
          },
        },
      );
      this.logger.log(
        `Collection account opened for merchant ${merchantId} on retry`,
      );
      return {
        account_number: result.accountNumber,
        account_name: result.accountName,
      };
    } catch (err) {
      await this.merchantModel.updateOne(
        { _id: merchant._id },
        {
          $set: {
            account_reference: reference,
            account_provision_error: describeError(err),
            ...(err instanceof AccountWithoutNumberError
              ? { safehaven_id: err.safehavenId }
              : {}),
            ...(isRefusal(err)
              ? { account_provision_attempts: MAX_AUTO_PROVISION_ATTEMPTS }
              : {}),
          },
        },
      );
      throw err;
    }
  }

  /** SafeHaven's id from an earlier creation reply for this organisation. */
  private async accountIdFromEarlierReply(
    merchant: MerchantDocument,
  ): Promise<string | null> {
    const replies = await this.safeHavenAuditLog.recent(
      merchant.owner_id,
      SafeHavenOperationType.SUBACCOUNT_CREATE,
      50,
    );
    // Oldest first: the first account SafeHaven created is the one to keep.
    for (const r of [...replies].reverse()) {
      const payload = r.raw_response;
      if (r.outcome === 'success' && typeof payload?._id === 'string') {
        return payload._id;
      }
    }
    return null;
  }

  /** The account SafeHaven created earlier, by its id (a GET: safe to repeat). */
  private async readExistingAccount(
    merchant: MerchantDocument,
    safehavenId: string,
  ): Promise<{ account_number: string; account_name: string | null }> {
    try {
      const account = await this.safeHavenService
        .accounts()
        .getAccount(safehavenId);
      if (!account?.accountNumber) {
        throw new AccountWithoutNumberError(
          safehavenId,
          typeof account?.status === 'string'
            ? `account status ${account.status}`
            : null,
        );
      }
      await this.merchantModel.updateOne(
        { _id: merchant._id },
        {
          $set: {
            account_number: account.accountNumber,
            account_name: account.accountName ?? null,
            account_provision_error: null,
          },
        },
      );
      this.logger.log(
        `Collection account found for merchant ${merchant._id.toString()} by SafeHaven id`,
      );
      return {
        account_number: account.accountNumber,
        account_name: account.accountName ?? null,
      };
    } catch (err) {
      await this.merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { account_provision_error: describeError(err) } },
      );
      throw err;
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private async provisionCorporateSubAccount(params: {
    merchantId: string;
    ownerId: string;
    email: string;
    phone: string;
    registrationNumber: string;
    identityType: IdentityType;
    identityNumber: string;
    identityId: string;
    reference: string;
  }): Promise<{
    accountNumber: string;
    accountName: string | null;
    safehavenId: string | null;
  }> {
    if (this.isSafeHavenMocked()) {
      // Dev without SafeHaven credentials: a recognisable fake account.
      this.logger.log(
        `[MOCK] Corporate sub-account for merchant ${params.merchantId}`,
      );
      return {
        accountNumber: `99${params.reference.slice(-8).replace(/\D/g, '7')}`,
        accountName: null,
        safehavenId: `mock-${params.reference}`,
      };
    }
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const payload = {
      phoneNumber: toE164(params.phone),
      emailAddress: params.email,
      externalReference: params.reference,
      identityId: params.identityId,
      companyRegistrationNumber: params.registrationNumber,
      autoSweep: false,
      // Production requires the validated-identity marker; sandbox wants the raw type.
      ...(isProd
        ? { identityType: 'vID' as const }
        : {
            identityType: params.identityType,
            identityNumber: params.identityNumber,
          }),
    };

    let response: SubAccountResponse | null = null;
    let outcome: 'success' | 'failed' = 'failed';
    let apiError: unknown = null;
    try {
      response = await this.safeHavenService
        .accounts()
        .createCorporateSubAccount(payload);
      outcome = 'success';
    } catch (err) {
      apiError = err;
    } finally {
      this.safeHavenAuditLog.log({
        user_id: params.ownerId,
        operation_type: SafeHavenOperationType.SUBACCOUNT_CREATE,
        request_payload: {
          ...payload,
          merchant_id: params.merchantId,
        },
        raw_response:
          response ??
          (apiError instanceof SafeHavenRefusedError &&
          apiError.reply &&
          typeof apiError.reply === 'object'
            ? (apiError.reply as Record<string, unknown>)
            : undefined),
        outcome,
        error_message: apiError instanceof Error ? apiError.message : null,
        reference: params.reference,
      });
    }

    if (apiError) {
      if (apiError instanceof Error) throw apiError;
      throw new ProviderException(
        'SafeHaven rejected the corporate sub-account request',
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'accounts.createCorporateSubAccount',
        { response: apiError },
      );
    }
    if (!response?.accountNumber && response?._id) {
      const message =
        typeof response.providerMessage === 'string'
          ? response.providerMessage
          : null;
      throw new AccountWithoutNumberError(response._id, message);
    }
    if (!response?.accountNumber) {
      const message =
        typeof response?.providerMessage === 'string'
          ? response.providerMessage
          : null;
      throw new NoAccountNumberError(message);
    }
    return {
      accountNumber: response.accountNumber,
      accountName: response.accountName ?? null,
      safehavenId: response._id ?? null,
    };
  }

  private toPreview(identity: VerifiedIdentity): DirectorPreview {
    return {
      firstName: identity.firstName,
      middleName: identity.middleName ?? '',
      lastName: identity.lastName,
      dateOfBirth: this.toDisplayDob(identity.dob),
      gender:
        identity.gender === 'MALE'
          ? 'male'
          : identity.gender === 'FEMALE'
            ? 'female'
            : null,
      phone: this.toLocalPhone(identity.phone),
      address: {
        state: identity.address?.state ?? '',
        lga: identity.address?.lga ?? '',
        city: identity.address?.city ?? '',
        street: identity.address?.street ?? '',
      },
    };
  }

  /**
   * The organisation's address checked against the place lists: a state and
   * (in Nigeria) an LGA from the lists, names and codes stored.
   */
  private organisationAddress(input: {
    state: string;
    lga: string;
    city: string;
    street: string;
    country_code?: string;
    state_code?: string;
    lga_code?: string;
    city_code?: string;
  }) {
    const { address, errors } = resolveAddress(input, { strict: true });
    if (Object.keys(errors).length > 0) {
      throw new ValidationException(
        Object.values(errors)[0],
        Object.fromEntries(
          Object.entries(errors).map(([field, message]) => [
            `organisation.address.${field}`,
            [message],
          ]),
        ),
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    return {
      street: address.street,
      city: address.city,
      lga: address.lga,
      state: address.state,
      country: address.country,
      country_code: address.country_code,
      state_code: address.state_code,
      lga_code: address.lga_code,
      city_code: address.city_code,
    };
  }

  /** SAFEHAVEN_MOCK_ENABLED: no real SafeHaven calls anywhere in this service. */
  private isSafeHavenMocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }

  private isBvnBypassEnabled(): boolean {
    return (
      isSafeHavenMocked(this.configService) &&
      this.configService.get<string>('BVN_BYPASS') === 'true'
    );
  }

  /** SafeHaven returns DD-MM-YYYY or DD/MM/YYYY; store YYYY-MM-DD. */
  private normaliseDob(dob: string): string {
    if (!dob) return '';
    const cleaned = dob.replace(/\//g, '-');
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) return cleaned;
    if (/^\d{2}-\d{2}-\d{4}$/.test(cleaned)) {
      const [day, month, year] = cleaned.split('-');
      return `${year}-${month}-${day}`;
    }
    return cleaned;
  }

  /** YYYY-MM-DD → DD-MM-YYYY, the convention the users collection uses. */
  private formatDobLegacy(dob: string): string {
    if (!dob) return '';
    const [year, month, day] = dob.split('-');
    return `${day}-${month}-${year}`;
  }

  /** YYYY-MM-DD → DD/MM/YYYY for display in the app. */
  private toDisplayDob(dob: string): string {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) return dob;
    const [year, month, day] = dob.split('-');
    return `${day}/${month}/${year}`;
  }

  /** Any Nigerian form → "0XXXXXXXXXX", or '' when empty. */
  private toLocalPhone(phone: string): string {
    if (!phone) return '';
    const e164 = toE164(phone);
    return e164.startsWith('+234') ? '0' + e164.substring(4) : e164;
  }

  private parsePhone(phone: string): MerchantPhone {
    const e164 = toE164(phone);
    return {
      phone_country_code: e164.substring(0, 4),
      phone_number: e164.substring(4),
    };
  }
}
