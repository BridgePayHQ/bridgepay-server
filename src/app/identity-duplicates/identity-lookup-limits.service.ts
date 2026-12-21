import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHmac } from 'crypto';
import { CacheService } from '@common/redis/cache.service';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { MailService } from '../modules/mail/mail.service';
import { parseAlertRecipients } from '../merchants/ops-alerts';
import { senderAddress } from '../merchants/sender-address';
import { SUPPORT_EMAIL } from './identity-duplicates.service';
import {
  RegistrationSession,
  RegistrationSessionDocument,
} from '../auth/schemas/registration-session.schema';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

/**
 * Defaults; each can be changed with the env var named beside it.
 * A SafeHaven BVN/NIN lookup is charged whether or not the person finishes
 * sign-up, so every limit here is about lookups (the paid call).
 */
export const LOOKUP_LIMIT_DEFAULTS = {
  /** IDENTITY_LOOKUP_COOLDOWN_SECONDS: wait between lookups for one email. */
  cooldownSeconds: 60,
  /** IDENTITY_LOOKUPS_PER_EMAIL: per email, per 24 hours. */
  perEmail: 3,
  /** IDENTITY_LOOKUPS_PER_NUMBER: per BVN/NIN, per 24 hours, across all emails. */
  perNumber: 3,
  /** IDENTITY_LOOKUPS_PER_IP: per IP address, per 24 hours (high: phone networks share IPs). */
  perIp: 20,
  /** IDENTITY_LOOKUPS_DAILY_CAP: every lookup on the platform, per 24 hours. 0 turns it off. */
  dailyCap: 500,
  /** IDENTITY_OTP_MAX_ATTEMPTS: wrong codes allowed per lookup. */
  otpAttempts: 5,
} as const;

/** Share of the daily cap at which operations get an early warning. */
const WARN_AT = 0.8;

export type LookupKind = 'personal' | 'business' | 'assistant';

export interface LookupAttempt {
  kind: LookupKind;
  email: string;
  identityNumber: string;
  ip?: string | null;
}

/** What reserve() counted, so release() can give it back. */
export interface LookupTicket {
  keys: string[];
}

type LimitReason = 'cooldown' | 'email' | 'number' | 'ip' | 'daily_cap';

/**
 * Caps paid BVN/NIN lookups so retries, scripts or a stolen list of numbers
 * can't run up the SafeHaven bill.
 *
 * reserve() is called just before SafeHaven is asked and counts the lookup
 * against the email, the number, the IP and the platform's daily total;
 * release() gives it back when SafeHaven did not charge (its debit failed).
 * Counts live in Redis; if Redis is down the lookup is allowed and the
 * per-session cap on the registration session still applies.
 *
 * Numbers are kept in Redis as an HMAC, never in the clear.
 */
@Injectable()
export class IdentityLookupLimitsService {
  private readonly logger = new Logger(IdentityLookupLimitsService.name);

  constructor(
    @InjectModel(RegistrationSession.name)
    private readonly sessionModel: Model<RegistrationSessionDocument>,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
    private readonly mail: MailService,
  ) {}

  /** Wrong identity codes allowed before a new lookup is needed. */
  get otpAttempts(): number {
    return this.setting('IDENTITY_OTP_MAX_ATTEMPTS', LOOKUP_LIMIT_DEFAULTS.otpAttempts);
  }

  /** Lookups one registration session may make (also the Redis-down fallback). */
  get perSession(): number {
    return this.setting('IDENTITY_LOOKUPS_PER_EMAIL', LOOKUP_LIMIT_DEFAULTS.perEmail);
  }

  // ─── Sign-up sessions ─────────────────────────────────────────────────────

  /**
   * Call just before asking SafeHaven for a lookup. Counts it against the
   * session (atomically, so parallel requests can't slip past) and against
   * the email, number, IP and daily limits. Throws when one is reached.
   */
  async reserveForSession(
    session: RegistrationSessionDocument,
    attempt: LookupAttempt,
  ): Promise<LookupTicket> {
    const max = this.perSession;
    const updated = await this.sessionModel
      .findOneAndUpdate(
        {
          _id: session._id,
          $or: [{ identity_lookups: { $lt: max } }, { identity_lookups: null }],
        },
        { $inc: { identity_lookups: 1 } },
        { new: true, projection: { identity_lookups: 1 } },
      )
      .lean();
    if (!updated) throw this.limitReached(attempt, 'email', DAY);
    session.identity_lookups = updated.identity_lookups ?? 1;
    try {
      return await this.reserve(attempt);
    } catch (err) {
      await this.giveBackToSession(session);
      throw err;
    }
  }

  /** SafeHaven did not charge (its debit failed): the lookup doesn't count. */
  async releaseForSession(
    session: RegistrationSessionDocument,
    ticket: LookupTicket,
  ): Promise<void> {
    await Promise.all([this.giveBackToSession(session), this.release(ticket)]);
  }

  /** Throws once this lookup has had too many wrong codes. */
  assertCodeAttemptsLeft(session: RegistrationSessionDocument): void {
    if ((session.identity_otp_failures ?? 0) >= this.otpAttempts) {
      throw this.tooManyCodes();
    }
  }

  /**
   * Records a wrong (or failed) identity code. At the cap, returns the error
   * to throw instead of the original one.
   */
  async recordCodeFailure(
    session: RegistrationSessionDocument,
  ): Promise<CustomException | null> {
    const updated = await this.sessionModel
      .findOneAndUpdate(
        { _id: session._id },
        { $inc: { identity_otp_failures: 1 } },
        { new: true, projection: { identity_otp_failures: 1 } },
      )
      .lean();
    session.identity_otp_failures = updated?.identity_otp_failures ?? (session.identity_otp_failures ?? 0) + 1;
    return session.identity_otp_failures >= this.otpAttempts ? this.tooManyCodes() : null;
  }

  private async giveBackToSession(session: RegistrationSessionDocument) {
    try {
      await this.sessionModel.updateOne(
        { _id: session._id, identity_lookups: { $gt: 0 } },
        { $inc: { identity_lookups: -1 } },
      );
      session.identity_lookups = Math.max(0, (session.identity_lookups ?? 1) - 1);
    } catch (err) {
      this.logger.warn(`Could not give back a session lookup: ${String(err)}`);
    }
  }

  /** Throws IDENTITY_LOOKUP_LIMIT when any limit is reached; otherwise counts the lookup. */
  async reserve(attempt: LookupAttempt): Promise<LookupTicket> {
    const email = attempt.email.trim().toLowerCase();
    const number = attempt.identityNumber.trim();
    const ip = attempt.ip?.trim() || null;
    const day = new Date().toISOString().slice(0, 10);

    const cooldownKey = `idlookup:cooldown:${this.hash(email)}`;
    const limits: { key: string; max: number; reason: LimitReason; ttl: number }[] = [
      {
        key: `idlookup:email:${this.hash(email)}`,
        max: this.setting('IDENTITY_LOOKUPS_PER_EMAIL', LOOKUP_LIMIT_DEFAULTS.perEmail),
        reason: 'email',
        ttl: DAY,
      },
      {
        key: `idlookup:number:${this.hash(number)}`,
        max: this.setting('IDENTITY_LOOKUPS_PER_NUMBER', LOOKUP_LIMIT_DEFAULTS.perNumber),
        reason: 'number',
        ttl: DAY,
      },
    ];
    if (ip) {
      limits.push({
        key: `idlookup:ip:${this.hash(ip)}`,
        max: this.setting('IDENTITY_LOOKUPS_PER_IP', LOOKUP_LIMIT_DEFAULTS.perIp),
        reason: 'ip',
        ttl: DAY,
      });
    }
    const dailyCap = this.setting('IDENTITY_LOOKUPS_DAILY_CAP', LOOKUP_LIMIT_DEFAULTS.dailyCap);
    const dailyKey = `idlookup:daily:${day}`;
    if (dailyCap > 0) {
      limits.push({ key: dailyKey, max: dailyCap, reason: 'daily_cap', ttl: 2 * DAY });
    }

    let counts: number[];
    try {
      if (await this.cache.get(cooldownKey)) {
        throw this.limitReached(attempt, 'cooldown', await this.cache.secondsLeft(cooldownKey));
      }
      counts = await this.cache.counts(limits.map((l) => l.key));
    } catch (err) {
      if (err instanceof CustomException) throw err;
      this.logger.warn(`Identity lookup limits unavailable (Redis): ${String(err)}`);
      return { keys: [] };
    }

    for (const [i, limit] of limits.entries()) {
      if (counts[i] >= limit.max) {
        const wait = await this.cache.secondsLeft(limit.key).catch(() => DAY);
        if (limit.reason === 'daily_cap') void this.alertOnce(day, 'reached', counts[i], dailyCap);
        throw this.limitReached(attempt, limit.reason, wait);
      }
    }

    try {
      const cooldown = this.setting(
        'IDENTITY_LOOKUP_COOLDOWN_SECONDS',
        LOOKUP_LIMIT_DEFAULTS.cooldownSeconds,
      );
      if (cooldown > 0) await this.cache.set(cooldownKey, '1', 'EX', cooldown);
      const after = await Promise.all(
        limits.map((l) => this.cache.incrementInWindow(l.key, l.ttl)),
      );
      const dailyIndex = limits.findIndex((l) => l.key === dailyKey);
      if (dailyIndex >= 0 && after[dailyIndex] >= Math.ceil(dailyCap * WARN_AT)) {
        void this.alertOnce(day, 'warning', after[dailyIndex], dailyCap);
      }
    } catch (err) {
      this.logger.warn(`Could not count an identity lookup (Redis): ${String(err)}`);
    }
    return { keys: limits.map((l) => l.key) };
  }

  /** SafeHaven did not charge for this lookup: it doesn't count. */
  async release(ticket: LookupTicket): Promise<void> {
    await Promise.all(
      ticket.keys.map((key) =>
        this.cache.decrement(key).catch((err: unknown) => {
          this.logger.warn(`Could not release an identity lookup (Redis): ${String(err)}`);
        }),
      ),
    );
  }

  /** The error for too many wrong identity codes. */
  tooManyCodes(): CustomException {
    return new CustomException(
      'Too many wrong codes. Go back and enter your BVN/NIN again to get a new code.',
      HttpStatus.TOO_MANY_REQUESTS,
      ErrorCodes.IDENTITY_LOOKUP_LIMIT,
      { reason: 'otp_attempts' },
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private limitReached(
    attempt: LookupAttempt,
    reason: LimitReason,
    retryAfterSeconds: number,
  ): CustomException {
    const wait = describeWait(retryAfterSeconds);
    const messages: Record<LimitReason, string> = {
      cooldown: `Please wait ${wait} before trying again.`,
      email: `You've tried to verify your BVN/NIN too many times. Try again in ${wait}, or contact support if you need help now.`,
      number: `This BVN/NIN has been tried too many times today. Try again in ${wait}, or contact support if you need help now.`,
      ip: `Too many verification attempts from this network. Try again in ${wait}, or contact support if you need help now.`,
      daily_cap: `BVN/NIN verification is busy right now. Please try again in a few hours, or contact support.`,
    };
    if (reason !== 'cooldown') {
      this.logger.warn(
        `Identity lookup limit (${reason}) for ${attempt.kind} sign-up ${attempt.email}${attempt.ip ? ` from ${attempt.ip}` : ''}`,
      );
    }
    const subject = 'I need help verifying my BVN/NIN';
    const body = [
      'Hello BridgePay Support,',
      '',
      `I can't finish verifying my BVN/NIN while signing up for a ${attempt.kind} account.`,
      '',
      `Email I signed up with: ${attempt.email}`,
      '',
      'Please help me.',
    ].join('\n');
    return new CustomException(messages[reason], HttpStatus.TOO_MANY_REQUESTS, ErrorCodes.IDENTITY_LOOKUP_LIMIT, {
      reason,
      retry_after_seconds: retryAfterSeconds,
      support: {
        email: SUPPORT_EMAIL,
        subject,
        body,
        mailto:
          `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}` +
          `&body=${encodeURIComponent(body)}`,
      },
    });
  }

  /** One email per day per level, to operations. */
  private async alertOnce(
    day: string,
    level: 'warning' | 'reached',
    used: number,
    cap: number,
  ): Promise<void> {
    try {
      const fresh = await this.cache.set(`idlookup:alerted:${level}:${day}`, '1', 'EX', 2 * DAY, 'NX');
      if (fresh !== 'OK') return;
      const subject =
        level === 'reached'
          ? `BVN/NIN lookups stopped: daily cap of ${cap} reached`
          : `BVN/NIN lookups at ${used} of today's cap of ${cap}`;
      const text = [
        subject,
        '',
        level === 'reached'
          ? 'New sign-ups cannot verify a BVN/NIN until the count resets at midnight UTC.'
          : 'Sign-ups will stop verifying BVN/NIN when the cap is reached.',
        'If this is normal traffic, raise IDENTITY_LOOKUPS_DAILY_CAP. If not, check the server logs for "Identity lookup limit" and the SafeHaven audit log (IDENTITY_INITIATE).',
      ].join('\n');
      this.logger.error(subject);
      const recipients = parseAlertRecipients(
        this.config.get<string>('IDENTITY_ALERT_EMAILS') ??
          this.config.get<string>('MERCHANT_OPS_ALERT_EMAILS'),
      );
      const env = this.config.get<string>('NODE_ENV');
      if (recipients.length === 0 || env === 'development' || env === 'staging') return;
      await this.mail.sendMail({ from: senderAddress(this.config), to: recipients, subject, text });
    } catch (err) {
      this.logger.warn(`Could not send the identity lookup alert: ${String(err)}`);
    }
  }

  private setting(name: string, fallback: number): number {
    const raw = this.config.get<string | number>(name);
    const value = typeof raw === 'number' ? raw : Number(raw);
    return raw !== undefined && raw !== null && raw !== '' && Number.isFinite(value) && value >= 0
      ? value
      : fallback;
  }

  private hash(value: string): string {
    const secret =
      this.config.get<string>('IDENTITY_HASH_SECRET') ??
      this.config.get<string>('JWT_SECRET') ??
      'bridgepay-identity';
    return createHmac('sha256', secret).update(value).digest('hex').slice(0, 32);
  }
}

function describeWait(seconds: number): string {
  if (seconds <= 90) return `${Math.max(1, Math.ceil(seconds))} seconds`;
  const minutes = Math.ceil(seconds / 60);
  if (minutes < 90) return `${minutes} minutes`;
  return `${Math.ceil(minutes / 60)} hours`;
}
