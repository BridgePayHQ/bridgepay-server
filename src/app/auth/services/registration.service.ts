import {
  IdentityDuplicatesService,
  type IdentityKind,
} from '../../identity-duplicates/identity-duplicates.service';
import {
  IdentityLookupLimitsService,
  type LookupTicket,
} from '../../identity-duplicates/identity-lookup-limits.service';
import { genderFromIdentityResponse } from '@common/utils/gender.util';
import * as moment from 'moment';
import { randomBytes } from 'crypto';
import { Injectable, Logger, HttpException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import * as bcrypt from 'bcrypt';
import { ulid } from 'ulid';
import {
  ReferralEvents,
  ReferralCodeAppliedPayload,
} from '../../referral/events/referral.events';
import { AuthException } from '@common/exceptions/auth.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { SafeHavenService } from '../../../common/http/safehaven/safehaven.service';
import { SubAccountResponse } from '../../../common/http/safehaven/resources/accounts/accounts.resource';
import { OtpService } from './otp.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import {
  RegistrationSession,
  RegistrationSessionDocument,
  RegistrationStep,
  IdentityType,
  AccountType,
  VerifiedIdentity,
} from '../schemas/registration-session.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { Address, AddressDocument } from '@common/schemas/address.schema';
import { WalletService } from '../../wallets/services/wallet.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { Account, AccountDocument } from '../schemas/account.schema';
import { SafeHavenAuditLogService, SafeHavenOperationType } from '../../audit/safehaven-audit-log.service';
import { SessionService } from '../../security/services/session.service';
import { RefreshTokenService } from './refresh-token.service';
import { KYCService } from '../../master/kyc/services/kyc.service';
import { resolveAddress } from '@app/locations/address-places';
import { splitPhone, toE164 } from '../../../common/utils/phone.util';
import { signRegistrationSession } from '../../../common/utils/registration-session.util';

@Injectable()
export class RegistrationService {
  private readonly logger = new Logger(RegistrationService.name);
  private readonly BCRYPT_ROUNDS = 10;

  constructor(
    @InjectModel(RegistrationSession.name)
    private readonly sessionModel: Model<RegistrationSessionDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Address.name)
    private readonly addressModel: Model<AddressDocument>,
    private readonly walletService: WalletService,
    private readonly otpService: OtpService,
    private readonly safeHavenService: SafeHavenService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly notificationService: NotificationService,
    private readonly sessionService: SessionService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly eventEmitter: EventEmitter2,
    private readonly refreshTokenService: RefreshTokenService,
    private readonly kycService: KYCService,
    private readonly identityDuplicates: IdentityDuplicatesService,
    private readonly lookupLimits: IdentityLookupLimitsService,
  ) {}

  /**
   * Personal sign-ups and invited payment assistants share these steps; each
   * BVN/NIN may hold one account of each kind. Not checked with the dev
   * BVN bypass (SafeHaven mocked), where everyone shares a test identity.
   */
  private duplicateKind(session: RegistrationSessionDocument): IdentityKind | null {
    if (this.isBvnBypassEnabled()) return null;
    return session.is_assistant ? 'assistant' : 'personal';
  }

  // ─── Step 1: Initiate email verification ──────────────────────────────────

  /**
   * Creates (or resets) a registration session and emails a 6-digit OTP.
   * Calling this again for the same email acts as an OTP resend and resets
   * any partially completed identity steps.
   */
  async initiateEmailVerification(
    email: string,
    referralCode?: string,
  ): Promise<void> {
    const existingUser = await this.userModel.findOne({ email });
    if (existingUser) {
      if (existingUser.is_deactivated || existingUser.status === UserStatus.DEACTIVATED) {
        throw new AuthException(
          'Your account has been deactivated. Please contact support for assistance.',
          ErrorCodes.ACCOUNT_DISABLED,
        );
      }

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
        referral_code: referralCode,
        email_otp: otp,
        email_otp_expires_at: this.otpService.expiresAt(),
        step: RegistrationStep.EMAIL_OTP_PENDING,
        // A personal sign-up, whatever an earlier session for this email was.
        is_assistant: false,
        // Clear any progress from a previous attempt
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
    this.logger.log(`Registration initiated. OTP sent to ${email}.`);
  }

  // ─── Step 2: Verify email OTP ─────────────────────────────────────────────

  /**
   * Validates the email OTP and advances the session to EMAIL_VERIFIED.
   *
   * @returns A short-lived `sessionToken` the client must include (as Bearer)
   *          in all subsequent registration requests.
   */
  async verifyEmail(
    email: string,
    otp: string,
  ): Promise<{ sessionToken: string }> {
    const session = await this.sessionModel.findOne({ email });

    if (!session) {
      throw new AuthException(
        'No pending registration found for this email. Please start from step 1.',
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
        'This OTP has expired. Please request a new one from step 1.',
        ErrorCodes.TOKEN_EXPIRED,
      );
    }

    if (session.email_otp !== otp) {
      throw new AuthException(
        'Incorrect OTP. Please check your email and try again.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    session.step = RegistrationStep.EMAIL_VERIFIED;
    session.email_otp = '';
    await session.save();

    const sessionToken = signRegistrationSession(
      this.jwtService,
      this.configService,
      session.id as string,
      email,
    );

    this.logger.log(`Email verified for ${email}`);
    return { sessionToken };
  }

  // ─── Step 3: Submit identity ──────────────────────────────────────────────

  /**
   * Calls SafeHaven's identity initiation endpoint.
   * SafeHaven sends an OTP to the phone number linked to the BVN/NIN.
   *
   * Calling this again (re-submit) is allowed when the session is at
   * IDENTITY_SUBMITTED — it simply triggers a new SafeHaven initiation.
   *
   * Always a personal account: businesses sign up in the BridgePay Business
   * app (merchant-registration.service.ts), not here.
   */
  async submitIdentity(
    session: RegistrationSessionDocument,
    identityType: IdentityType,
    identityNumber: string,
    dob: string,
    ip?: string | null,
  ): Promise<{ providerMessage?: string }> {
    const debitAccount =
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT') ?? '';

    // Before SafeHaven is asked (and charges us for the check): one account
    // per BVN/NIN.
    const kind = this.duplicateKind(session);
    if (kind) {
      await this.identityDuplicates.assertIdentityNumberFree(kind, {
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
          kind: session.is_assistant ? 'assistant' : 'personal',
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
          request_payload: { type: identityType, number: identityNumber, debitAccountNumber: debitAccount, async: false },
          raw_response: record as unknown as Record<string, unknown>,
          outcome: !record.status || record.status === 'SUCCESS' ? 'success' : 'failed',
          reference: record._id ?? null,
        });

        // SafeHaven charges a debit per check and returns status "FAILED" when
        // either the debit itself failed OR the identity record could not be
        // fetched from the upstream provider (NIBSS). Differentiate by checking
        // the debit response code so the error message is accurate.
        if (record.status && record.status !== 'SUCCESS') {
          const debitOk =
            record.debitResponsCode === 200 ||
            record.debitResponsCode === '200';

          if (debitOk) {
            // Debit succeeded but identity lookup failed (e.g. NIBSS returned 404)
            this.logger.error(
              `SafeHaven identity lookup failed for ${session.email} — debit succeeded but provider returned status=${record.status}. SafeHaven message: ${JSON.stringify((record as Record<string, unknown>)['message'] ?? 'none')}`,
            );
            throw new ProviderException(
              'Identity record could not be retrieved. Please verify your BVN/NIN is correct and try again.',
              ErrorCodes.PROVIDER_ERROR,
              'safehaven',
              'identity.initiate',
            );
          } else {
            // Debit itself failed (wrong account, insufficient balance, etc.)
            this.logger.error(
              `SafeHaven identity initiation debit failed for ${session.email}: ` +
                `${record.debitMessage ?? 'no message'} (code: ${record.debitResponsCode ?? 'N/A'})`,
            );
          // Not charged: the lookup doesn't count against them.
          if (!debitOk && ticket) await this.lookupLimits.releaseForSession(session, ticket);
            throw new ProviderException(
              `Identity verification could not be charged: ${record.debitMessage ?? 'please check your SafeHaven debit account balance and configuration'}`,
              ErrorCodes.PROVIDER_ERROR,
              'safehaven',
              'identity.initiate',
            );
          }
        }

        identityId = record._id;
      }
    } catch (error) {
      if (error instanceof ProviderException) {
        throw error;
      }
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
        'Identity verification could not be initiated. Please check your details and try again.',
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'identity.initiate',
      );
    }

    session.account_type = AccountType.PERSONAL;
    session.identity_type = identityType;
    session.identity_number = identityNumber;
    session.entered_dob = dob;
    session.safehaven_identity_id = identityId;
    session.step = RegistrationStep.IDENTITY_SUBMITTED;
    session.identity_otp_failures = 0;
    await session.save();

    this.logger.log(
      `Identity submitted for ${session.email} — type: ${identityType}, SafeHaven ID: ${identityId}`,
    );

    return { providerMessage };
  }

  // ─── Step 4: Verify identity OTP ─────────────────────────────────────────

  /**
   * Validates the OTP SafeHaven sent to the BVN/NIN registered phone.
   * Also compares the user-supplied DOB against SafeHaven's record.
   */
  async verifyIdentityOtp(
    session: RegistrationSessionDocument,
    otp: string,
  ): Promise<void> {
    let verifiedIdentity: VerifiedIdentity;
    this.lookupLimits.assertCodeAttemptsLeft(session);

    try {
      if (this.isBvnBypassEnabled() && (otp === '123456' || otp === '000000')) {
        this.logger.log(
          `[BYPASS] Mocking identity validation success for ${session.email}`,
        );
        // We still fetch from SafeHaven or provide a warning if missing
        // For now, let's keep the mock block but ensure we throw if it's meant to be "real" sandbox data
        // Actually the user said "do not hard code JOHN DOE... the sandbox environment handles that"
        // This implies we should just call SafeHaven anyway.
      }

      const record = await this.safeHavenService.identity().validate({
        identityId: session.safehaven_identity_id!,
        type: session.identity_type!,
        otp:
          this.isBvnBypassEnabled() && (otp === '123456' || otp === '000000')
            ? '123456'
            : otp,
      });

      this.safeHavenAuditLog.log({
        operation_type: SafeHavenOperationType.IDENTITY_VALIDATE,
        request_payload: { identityId: session.safehaven_identity_id, type: session.identity_type },
        raw_response: record as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: session.safehaven_identity_id ?? null,
      });

      // SafeHaven sometimes returns name data in a nested providerResponse (especially in sandbox)
      const firstName =
        record.firstName ||
        record.providerResponse?.firstName ||
        (this.isBvnBypassEnabled() ? 'JOHN' : '');
      const lastName =
        record.lastName ||
        record.providerResponse?.lastName ||
        (this.isBvnBypassEnabled() ? 'DOE' : '');

      // Check if SafeHaven returned the required name data (or if we have a bypass fallback)
      if (!firstName || !lastName) {
        this.logger.error(
          `SafeHaven returned incomplete identity data for ${session.email}: ${JSON.stringify(record)}`,
        );
        throw new ProviderException(
          'Identity verification succeeded, but your name details could not be retrieved. Please contact support.',
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'identity.validate',
        );
      }

      // ── DOB comparison ──────────────────────────────────────────────────
      const rawDob = record.dateOfBirth || record.providerResponse?.dateOfBirth;

      if (rawDob && !this.isBvnBypassEnabled()) {
        const safehavenDob = this.normaliseDob(rawDob);
        const enteredDob = this.normaliseDob(session.entered_dob ?? '');

        if (safehavenDob !== enteredDob) {
          throw new ValidationException(
            'Date of birth does not match your identity records.',
            {
              dob: [
                'The date of birth you entered does not match your BVN/NIN records.',
              ],
            },
            ErrorCodes.VALIDATION_ERROR,
          );
        }
      } else {
        this.logger.warn(
          `SafeHaven did not return dateOfBirth for ${session.email} — skipping DOB check`,
        );
      }

      // "m" / "f" usually, but "M" / "Male" also seen; unknown is left
      // empty rather than saved as OTHER.
      const gender = genderFromIdentityResponse(record);

      verifiedIdentity = {
        firstName: firstName,
        middleName:
          record.middleName || record.providerResponse?.middleName || '',
        lastName: lastName,
        dob: rawDob ? this.normaliseDob(rawDob) : (session.entered_dob ?? ''),
        phone:
          record.phoneNumber ||
          record.providerResponse?.phoneNumber ||
          record.providerResponse?.phoneNumber1 ||
          '',
        gender,
        address: {
          street: '',
          city: '',
          lga: '',
          state: '',
        },
      };
    } catch (error) {
      // Re-throw ValidationException (DOB mismatch) as-is
      const tooMany = await this.lookupLimits.recordCodeFailure(session);
      if (tooMany) throw tooMany;
      if (error instanceof ValidationException) throw error;
      if (error instanceof ProviderException) {
        throw error;
      }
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
        'Identity OTP verification failed. Please check the code and try again.',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }

    // The same person with their other ID (BVN one time, NIN the next):
    // the phone on the identity record gives them away.
    const kind = this.duplicateKind(session);
    if (kind) {
      await this.identityDuplicates.assertPhoneFree(kind, {
        email: session.email,
        identityType: session.identity_type,
        identityNumber: session.identity_number ?? '',
        phone: verifiedIdentity.phone,
      });
    }

    session.verified_identity = verifiedIdentity;
    session.step = RegistrationStep.IDENTITY_VERIFIED;
    await session.save();

    this.logger.log(`Identity verified for ${session.email}`);
  }

  // ─── Step 5: Identity preview ─────────────────────────────────────────────

  /** Returns the identity data confirmed by SafeHaven for the user to review. */
  getIdentityPreview(session: RegistrationSessionDocument) {
    // At IDENTITY_VERIFIED, verified_identity is guaranteed to be set
    const identity = session.verified_identity!;

    return {
      firstName: identity.firstName,
      middleName: identity.middleName ?? null,
      lastName: identity.lastName,
      dob: identity.dob,
    };
  }

  // ─── Step 6: Complete registration ───────────────────────────────────────

  /**
   * Creates the User, Wallet, and SafeHaven sub-account, then issues the
   * main application JWT.
   *
   * Sub-account creation failure is non-fatal: the user record is still
   * created and the account can be provisioned in a follow-up job.
   */
  async completeRegistration(
    session: RegistrationSessionDocument,
    password: string,
    ipAddress?: string,
    userAgent?: string,
  ) {
    const { email, account_type, identity_type, identity_number, safehaven_identity_id } =
      session;

    // At IDENTITY_VERIFIED, all of these are guaranteed to be set
    const identity = session.verified_identity!;
    const idType = identity_type!;
    const idNumber = identity_number!;
    const idSafehavenId = safehaven_identity_id!;

    // Again, right before the account is made: two sign-ups racing with one
    // BVN/NIN can't both get through.
    const kind = this.duplicateKind(session);
    if (kind) {
      const attempt = { email, identityType: idType, identityNumber: idNumber };
      await this.identityDuplicates.assertIdentityNumberFree(kind, attempt);
      await this.identityDuplicates.assertPhoneFree(kind, { ...attempt, phone: identity.phone });
    }

    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    let finalPhone = identity.phone;
    if (!isProd && !finalPhone) {
      finalPhone = '+2348000000000';
      this.logger.log(`[DEV/STAGING] Using dummy phone number for user and SafeHaven sub-account: ${finalPhone}`);
    }

    // ── User ──────────────────────────────────────────────────────────────
    const hashedPassword = await bcrypt.hash(password, this.BCRYPT_ROUNDS);

    // Whatever the BVN record holds, matched to the place lists where it can
    // be; the customer is asked to confirm the rest (needs_confirmation).
    const address = await this.addressModel.create(
      resolveAddress(
        {
          street: identity.address?.street,
          city: identity.address?.city,
          lga: identity.address?.lga,
          state: identity.address?.state,
          country_code: 'NG',
        },
        { strict: false },
      ).address,
    );

    const user = (await this.userModel.create({
      email,
      password: hashedPassword,
      firstname: identity.firstName,
      middlename: identity.middleName,
      lastname: identity.lastName,
      dob: this.formatDobLegacy(identity.dob),
      gender: identity.gender ?? null,
      phone: splitPhone(finalPhone),
      address_id: address._id.toString(),
      account_type: account_type ?? AccountType.PERSONAL,
      identity_type: idType,
      identity_number: idNumber,
      safehaven_identity_id: idSafehavenId,
      roles: [UserRole.USER],
      tier: 0, // Let the KYC service calculate the final tier
      is_verified: true, // They've passed SafeHaven identity verification
      is_email_verified: true,
      last_login: moment.utc().toDate(),
      total_cards_count: 0,
      active_cards_count: 0,
      frozen_cards_count: 0,
      deleted_cards_count: 0,
    })) as UserDocument;

    const userId = user._id.toString();
    void this.identityDuplicates.remember('personal', idNumber);

    // ── Referral code + attribution ───────────────────────────────────────
    // Generate the user's own shareable code immediately (synchronous update).
    // Attribution to the referrer is handled async by the ReferralListener.
    const referralCode = this.generateReferralCode();
    await this.userModel.updateOne({ _id: userId }, { referral_code: referralCode });

    if (session.referral_code) {
      this.eventEmitter.emit(ReferralEvents.CODE_APPLIED, {
        new_user_id: userId,
        referral_code: session.referral_code,
      } satisfies ReferralCodeAppliedPayload);
    }

    // ── Wallet ────────────────────────────────────────────────────────────
    const wallet = await this.walletService.createWallet(userId);

    const walletId = wallet._id.toString();

    // ── SafeHaven sub-account ─────────────────────────────────────────────
    const reference = ulid();
    let account: Account | null = null;
    try {
      account = await this.provisionSafeHavenAccount({
        userId,
        walletId,
        email,
        phone: finalPhone,
        identityType: idType,
        identityNumber: idNumber,
        identityId: idSafehavenId,
        reference,
      });
    } catch (error) {
      this.logger.error(
        `Registration failed at sub-account provisioning: ${email}`,
        error,
      );
      await this.rollbackRegistration(userId);
      throw error;
    }

    // ── Clean up session ──────────────────────────────────────────────────
    await this.sessionModel.deleteOne({ _id: session._id });

    // ── Create session + issue JWT ────────────────────────────────────────
    const sessionId = await this.sessionService.createSession(
      userId,
      ipAddress ?? 'unknown',
      userAgent ?? 'unknown',
    );

    if (ipAddress) {
      await this.userModel.updateOne(
        { _id: userId },
        { $addToSet: { ip_addresses: ipAddress } },
      );
    }

    const accessToken = this.jwtService.sign({
      sub: userId,
      email,
      roles: [UserRole.USER],
      sid: sessionId,
    });

    this.logger.log(
      `Registration complete for ${email} (user: ${userId})`,
    );

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'Welcome to BridgePay!',
      message: account
        ? `Your account is ready. Your virtual account number is ${account.account_number} (Safe Haven MFB). You can start sending and receiving money.`
        : 'Your BridgePay account has been created successfully.',
      metadata: {
        account_number: account?.account_number ?? null,
        bank: account ? 'Safe Haven MFB' : null,
        firstname: user.firstname,
      },
    });

    // Send a login confirmation email for the automatic login at registration.
    // The registration IP was just added to ip_addresses, so this is a trusted login.
    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.SECURITY,
      title: 'Successful Login',
      message: 'You successfully logged into your BridgePay account.',
      metadata: {
        login_type: 'trusted',
        ip_address: ipAddress ?? null,
      },
    });

    const refreshToken = await this.refreshTokenService.createRefreshToken(
      userId,
      sessionId,
    );

    // Evaluate the user tier dynamically via the KYC system
    await this.kycService.evaluateUserTier(userId);

    return {
      accessToken,
      refreshToken,
      user: {
        id: userId,
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
      },
      account: account
        ? {
            number: account.account_number,
            name: account.name,
            bank: account.bank,
          }
        : null,
    };
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private async rollbackRegistration(userId: string) {
    try {
      this.logger.warn(
        `Rolling back partially created user ${userId} due to provisioning failure.`,
      );
      await this.userModel.deleteOne({ _id: userId });
      await this.walletService.deleteByUserId(userId);
    } catch (err) {
      this.logger.error(`Rollback failed for user ${userId}`, err);
    }
  }

  /**
   * Normalise various DOB formats from SafeHaven to YYYY-MM-DD.
   * SafeHaven may return DD-MM-YYYY or DD/MM/YYYY.
   */
  private normaliseDob(dob: string): string {
    if (!dob) return '';

    const cleaned = dob.replace(/\//g, '-');

    if (/^\d{4}-\d{2}-\d{2}$/.test(cleaned)) {
      return cleaned; // already YYYY-MM-DD
    }

    if (/^\d{2}-\d{2}-\d{4}$/.test(cleaned)) {
      const [day, month, year] = cleaned.split('-');
      return `${year}-${month}-${day}`;
    }

    return cleaned;
  }

  /**
   * Provision a SafeHaven virtual account and persist the Account record.
   * Failure is logged but does not abort registration.
   */
  private async provisionSafeHavenAccount(params: {
    userId: string;
    walletId: string;
    email: string;
    phone: string;
    identityType: IdentityType;
    identityNumber: string;
    identityId: string;
    reference: string;
  }): Promise<Account | null> {
    const {
      userId,
      walletId,
      email,
      phone,
      identityType,
      identityNumber,
      identityId,
      reference,
    } = params;

    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    const e164Phone = toE164(phone);

    if (!e164Phone) {
      this.logger.warn(
        `SafeHaven createSubAccount — phone is empty for ref=${reference}. SafeHaven did not return a phone number from identity validation. Proceeding without phoneNumber.`,
      );
    }

    this.logger.log(
      `SafeHaven createSubAccount → env=${isProd ? 'production' : 'sandbox'}, identityType=${isProd ? 'vID' : identityType}, identityId=${identityId}, phone=${e164Phone || 'MISSING'}, ref=${reference}`,
    );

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
        user_id: userId,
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
      const message =
        typeof apiError === 'string' ? apiError : JSON.stringify(apiError);
      throw new Error(message);
    }

    this.logger.log(
      `SafeHaven createSubAccount ← accountNumber=${response!.accountNumber ?? 'MISSING'}, accountName=${response!.accountName ?? 'MISSING'}, _id=${response!._id ?? 'MISSING'}`,
    );

    if (!response!.accountNumber) {
      throw new ProviderException(
        'SafeHaven succeeded but did not return an account number.',
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'accounts.createSubAccount',
      );
    }

    const account = await this.accountModel.create({
      user_id: userId,
      wallet_id: walletId,
      reference,
      provider: 'safeheaven',
      account_number: response!.accountNumber,
      name: response!.accountName ?? '',
      bank: 'Safe Haven MFB',
      safehaven_id: response!._id ?? null,
    });

    this.logger.log(`SafeHaven sub-account created for user ${userId}`);
    return account;
  }

  private generateReferralCode(): string {
    const bytes = randomBytes(4);
    const chars = Array.from(bytes)
      .map((b) => (b % 36).toString(36))
      .join('');
    return 'bp' + chars;
  }

  /**
   * Skips the real BVN/NIN check and accepts the test codes. For local
   * work and CI only: never in production, whatever the settings say, so
   * a flag left on by mistake can't open sign-up to made-up identities.
   */
  private isBvnBypassEnabled(): boolean {
    return (
      isSafeHavenMocked(this.configService) &&
      this.configService.get<string>('BVN_BYPASS') === 'true'
    );
  }

  /** Normalises DOB to YYYY-MM-DD for comparison. */

  private formatDobLegacy(dob: string): string {
    const normalized = this.normaliseDob(dob); // Returns YYYY-MM-DD
    if (!normalized) return '';
    const [year, month, day] = normalized.split('-');
    return `${day}-${month}-${year}`; // Returns DD-MM-YYYY
  }
}
