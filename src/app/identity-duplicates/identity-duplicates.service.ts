import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { createHmac } from 'crypto';
import { FilterQuery, Model, PipelineStage } from 'mongoose';
import { CacheService } from '@common/redis/cache.service';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { maskIdentityNumber } from '@common/utils/mask-identity.util';
import { User, UserDocument } from '../users/schemas/user.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../merchants/schemas/merchant-user.schema';
import { Assistant, AssistantDocument } from '../assistants/schemas/assistant.schema';

/**
 * The three kinds of account a person can open. Each is its own entity, so
 * one BVN/NIN may hold one of each, but never two of the same kind.
 */
export type IdentityKind = 'personal' | 'business' | 'assistant';

export const SUPPORT_EMAIL = 'support@bridgepay.com.ng';

const KIND_LABEL: Record<IdentityKind, string> = {
  personal: 'personal',
  business: 'business',
  assistant: 'payment assistant',
};

/** How long "this number is taken" is remembered; purges clear it sooner. */
const TAKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface IdentityAttempt {
  email: string;
  identityType?: string | null;
  identityNumber: string;
}

/** Someone in a duplicate group, as the admin report lists them. */
export interface DuplicateMember {
  id: string;
  email: string;
  name: string;
  status: string | null;
  created_at: Date;
}

export interface DuplicateGroup {
  /** What they share: the masked BVN/NIN, the phone, or name and birthday. */
  match: string;
  count: number;
  members: DuplicateMember[];
}

export interface DuplicateReport {
  kind: IdentityKind;
  /** Same BVN/NIN: from before the check existed (now blocked at sign-up). */
  same_identity_number: DuplicateGroup[];
  /** Same phone on the identity record: very likely one person. */
  same_phone: DuplicateGroup[];
  /** Same name and date of birth: worth a look, can be two people. */
  same_name_and_dob: DuplicateGroup[];
}

function formatDob(dob: string | Date): string {
  return dob instanceof Date ? dob.toISOString().slice(0, 10) : String(dob);
}

/** The last ten digits of a Nigerian number, however it was written. */
export function phoneKey(phone: string | null | undefined): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : null;
}

/**
 * Stops one person opening several accounts of the same kind with one BVN
 * or NIN (or a second BVN/NIN on the same phone), and lists the duplicates
 * that already exist for operations.
 *
 * The number check runs before SafeHaven is asked (each check costs us a
 * debit) and again just before the account is created. A number known to be
 * taken is remembered in Redis, keyed by an HMAC of the number so the raw
 * BVN/NIN is never stored there; "not taken" is never cached, so a stale
 * answer can't let a duplicate through.
 */
@Injectable()
export class IdentityDuplicatesService {
  private readonly logger = new Logger(IdentityDuplicatesService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
  ) {}

  // ─── Sign-up checks ───────────────────────────────────────────────────────

  /** Throws IDENTITY_ALREADY_REGISTERED when this BVN/NIN has an account of this kind. */
  async assertIdentityNumberFree(
    kind: IdentityKind,
    attempt: IdentityAttempt,
  ): Promise<void> {
    const number = attempt.identityNumber?.trim();
    if (!number) return;
    if (await this.isIdentityNumberTaken(kind, number)) {
      this.logger.warn(
        `Blocked ${kind} sign-up for ${attempt.email}: ${attempt.identityType ?? 'ID'} ${maskIdentityNumber(number)} already has an account`,
      );
      throw this.alreadyRegistered(kind, attempt, 'identity_number');
    }
  }

  /**
   * Throws IDENTITY_ALREADY_REGISTERED when the phone on the verified
   * identity record already belongs to an account of this kind: the same
   * person signing up with their other ID (BVN one time, NIN the next).
   */
  async assertPhoneFree(
    kind: IdentityKind,
    attempt: IdentityAttempt & { phone: string | null | undefined },
  ): Promise<void> {
    const key = phoneKey(attempt.phone);
    if (!key) return;
    const filter: FilterQuery<unknown> = {
      'phone.phone_number': { $in: [key, `0${key}`, `234${key}`, `+234${key}`] },
      ...this.liveFilter(kind),
    };
    const taken = await this.model(kind).exists(filter);
    if (taken) {
      this.logger.warn(
        `Blocked ${kind} sign-up for ${attempt.email}: the phone on ${attempt.identityType ?? 'ID'} ${maskIdentityNumber(attempt.identityNumber)} already has an account`,
      );
      throw this.alreadyRegistered(kind, attempt, 'phone');
    }
  }

  /** Call once the account exists, so the next attempt is answered from Redis. */
  async remember(kind: IdentityKind, identityNumber: string | null | undefined) {
    const number = identityNumber?.trim();
    if (!number) return;
    try {
      await this.cache.set(this.cacheKey(kind, number), '1', 'EX', TAKEN_TTL_SECONDS);
    } catch (err) {
      this.logger.warn(`Could not cache a taken ${kind} identity: ${String(err)}`);
    }
  }

  /** Call when an account is purged and its BVN/NIN is free again. */
  async forget(kind: IdentityKind, identityNumber: string | null | undefined) {
    const number = identityNumber?.trim();
    if (!number) return;
    try {
      await this.cache.del(this.cacheKey(kind, number));
    } catch (err) {
      this.logger.warn(`Could not clear a ${kind} identity from the cache: ${String(err)}`);
    }
  }

  private async isIdentityNumberTaken(kind: IdentityKind, number: string) {
    const key = this.cacheKey(kind, number);
    try {
      if (await this.cache.get(key)) return true;
    } catch {
      // Redis down: the database answers.
    }
    const taken = await this.model(kind).exists({
      identity_number: number,
      ...this.liveFilter(kind),
    } as FilterQuery<unknown>);
    if (taken) await this.remember(kind, number);
    return Boolean(taken);
  }

  // ─── Operations report ────────────────────────────────────────────────────

  async report(kind: IdentityKind, limit = 100): Promise<DuplicateReport> {
    const live = this.liveFilter(kind);
    const member = {
      id: { $toString: '$_id' },
      email: '$email',
      name: { $trim: { input: { $concat: [{ $ifNull: ['$firstname', ''] }, ' ', { $ifNull: ['$lastname', ''] }] } } },
      status: { $ifNull: ['$status', null] },
      created_at: '$created_at',
    };
    const grouped = (match: Record<string, unknown>, by: unknown): PipelineStage[] => [
      { $match: { ...live, ...match } },
      { $sort: { created_at: 1 } },
      { $group: { _id: by, count: { $sum: 1 }, members: { $push: member } } },
      { $match: { count: { $gt: 1 } } },
      { $sort: { count: -1 } },
      { $limit: limit },
    ];
    const phoneDigits = { $ifNull: ['$phone.phone_number', ''] };
    const model = this.model(kind) as Model<unknown>;
    const [byNumber, byPhone, byNameDob] = await Promise.all([
      model.aggregate<{ _id: string; count: number; members: DuplicateMember[] }>(
        grouped({ identity_number: { $nin: [null, ''] } }, '$identity_number'),
      ),
      model.aggregate<{ _id: string; count: number; members: DuplicateMember[] }>(
        grouped(
          { 'phone.phone_number': { $nin: [null, ''] } },
          // Last ten digits, so 0801… and 801… are one phone.
          {
            $substrCP: [
              phoneDigits,
              { $max: [0, { $subtract: [{ $strLenCP: phoneDigits }, 10] }] },
              10,
            ],
          },
        ),
      ),
      model.aggregate<{
        _id: { first: string; last: string; dob: string | Date };
        count: number;
        members: DuplicateMember[];
      }>(
        grouped(
          { firstname: { $nin: [null, ''] }, lastname: { $nin: [null, ''] }, dob: { $nin: [null, ''] } },
          {
            first: { $toLower: '$firstname' },
            last: { $toLower: '$lastname' },
            dob: '$dob',
          },
        ),
      ),
    ]);
    // A name-and-birthday group whose members all share one BVN/NIN is
    // already in the first list; keep the rest.
    return {
      kind,
      same_identity_number: byNumber.map((g) => ({
        match: maskIdentityNumber(g._id) ?? '',
        count: g.count,
        members: g.members,
      })),
      same_phone: byPhone
        .filter((g) => g._id && g._id.length === 10)
        .map((g) => ({
          match: `0${g._id.slice(0, 3)}****${g._id.slice(-3)}`,
          count: g.count,
          members: g.members,
        })),
      same_name_and_dob: byNameDob.map((g) => ({
        match: `${g.members[0]?.name ?? ''} · born ${formatDob(g._id.dob)}`,
        count: g.count,
        members: g.members,
      })),
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * The three collections share the fields these queries touch (identity_number,
   * phone, names, dob, email), so they are queried through one shape.
   */
  private model(kind: IdentityKind): Model<UserDocument> {
    switch (kind) {
      case 'business':
        return this.merchantUserModel as unknown as Model<UserDocument>;
      case 'assistant':
        return this.assistantModel as unknown as Model<UserDocument>;
      default:
        return this.userModel;
    }
  }

  /**
   * Accounts that still count. A purged personal account keeps its BVN/NIN
   * for the AML record but no longer blocks; a deactivated one waiting to be
   * purged still does (support can restore it).
   */
  private liveFilter(kind: IdentityKind): Record<string, unknown> {
    return kind === 'assistant' ? {} : { purged_at: null };
  }

  private cacheKey(kind: IdentityKind, number: string): string {
    const secret =
      this.config.get<string>('IDENTITY_HASH_SECRET') ??
      this.config.get<string>('JWT_SECRET') ??
      'bridgepay-identity';
    const digest = createHmac('sha256', secret).update(number).digest('hex');
    return `identity:taken:${kind}:${digest}`;
  }

  private alreadyRegistered(
    kind: IdentityKind,
    attempt: IdentityAttempt,
    reason: 'identity_number' | 'phone',
  ): CustomException {
    const idLabel = attempt.identityType?.toUpperCase() || 'BVN/NIN';
    const masked = maskIdentityNumber(attempt.identityNumber) ?? '';
    const subject = `Account already exists for my ${idLabel}`;
    const body = [
      'Hello BridgePay Support,',
      '',
      `I tried to open a ${KIND_LABEL[kind]} account, but I was told one already exists for my ${idLabel}.`,
      '',
      `Email I signed up with: ${attempt.email}`,
      `ID type: ${idLabel}`,
      `ID number: ${masked}`,
      '',
      'Please help me look into it.',
    ].join('\n');
    const mailto =
      `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(subject)}` +
      `&body=${encodeURIComponent(body)}`;
    const message =
      reason === 'phone'
        ? `A BridgePay ${KIND_LABEL[kind]} account already exists for the phone number linked to this ${idLabel}. If it isn't yours or you can't get into it, contact BridgePay support and we'll look into it.`
        : `A BridgePay ${KIND_LABEL[kind]} account already exists for this ${idLabel}. If it isn't yours or you can't get into it, contact BridgePay support and we'll look into it.`;
    return new CustomException(
      message,
      HttpStatus.CONFLICT,
      ErrorCodes.IDENTITY_ALREADY_REGISTERED,
      {
        reason,
        support: { email: SUPPORT_EMAIL, subject, body, mailto },
      },
    );
  }
}
