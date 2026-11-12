import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { statusFromQuery } from '../../merchants/provider-outcome';

/** SafeHaven's answer, reduced to what the money needs. */
export type LookupStatus = 'completed' | 'failed' | 'pending' | 'not_found';

export interface TransferLookupInput {
  /** Our reference: the `paymentReference` we sent. */
  reference: string;
  /** SafeHaven's session id, if we were given one. */
  sessionId?: string | null;
  /** Whose sub-account statement shows the movement: the user… */
  userId?: string | null;
  /** …or the SafeHaven account id directly (e.g. a BridgePay account). */
  accountId?: string | null;
  /** The side of that account the movement is on (default Debit). */
  side?: 'Debit' | 'Credit';
  /** When it was sent (the statement is searched from a day before to three days after). */
  at: Date;
  /** Search the statement up to here instead (e.g. now, when `at` is only the first attempt). */
  until?: Date;
}

export interface TransferLookup {
  status: LookupStatus;
  /** SafeHaven's own status word (or "not found"). */
  rawStatus: string;
  /** The status query's answer, when there was one (carries the charges). */
  answer: Record<string, unknown> | null;
  /** The session id, known or found on the statement: save it. */
  sessionId: string | null;
  foundOnStatement: boolean;
  detail: string;
}

/**
 * How long a transfer SafeHaven has no record of, and that no statement
 * line names, is given before it counts as never sent. Statement lines
 * appear the moment SafeHaven debits, so two hours is generous.
 */
export const NOT_FOUND_RELEASE_AFTER_MS = 2 * 60 * 60 * 1_000;

const DAY = 86_400_000;
const FAILED = ['failed', 'reversed', 'canceled', 'cancelled', 'declined'];
const DONE = ['completed', 'successful', 'success'];
const NOT_FOUND = /unable to locate|not found|no record/i;

export function normaliseStatus(raw: string): Exclude<LookupStatus, 'not_found'> {
  const s = raw.toLowerCase();
  if (DONE.includes(s)) return 'completed';
  if (FAILED.includes(s)) return 'failed';
  return 'pending';
}

/**
 * Finds out what SafeHaven did with a transfer we sent (WALLET_BALANCE_MODEL.md).
 *
 * On LIVE SafeHaven the status query (TQS) only finds a transfer by
 * SafeHaven's session id; by our paymentReference it answers "Unable to
 * locate record" even for transfers that went out (seen 12 Nov 2026). So
 * when we have no session id (the transfer's answer was lost, a crash,
 * some "Pending" answers), the account statement is searched for the line
 * whose narration names our reference ("NIP Outward Transfer|<note>|
 * <our reference>|<name>"); that line carries the session id.
 *
 * `not_found` is returned only when the statement was read successfully,
 * no line names the reference, and SafeHaven's status query has no record
 * either: the transfer never left the account. Callers release it once it
 * is older than NOT_FOUND_RELEASE_AFTER_MS. Every other doubt is `pending`,
 * never failed: an uncertain answer never gives money back.
 */
@Injectable()
export class TransferLookupService {
  private readonly logger = new Logger(TransferLookupService.name);

  constructor(
    private readonly safeHavenService: SafeHavenService,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
  ) {}

  async lookup(input: TransferLookupInput): Promise<TransferLookup> {
    let sessionId = input.sessionId || null;
    let line: StatementEntry | undefined;
    let statementRead = false;
    let detail = '';

    if (!sessionId) {
      const accountId = input.accountId ?? (await this.accountIdOf(input.userId));
      if (accountId) {
        try {
          line = await this.findOnStatement(accountId, input.reference, input.side ?? 'Debit', input.at, input.until);
          statementRead = true;
          if (line) sessionId = line.paymentReference || line.sessionId || null;
        } catch (err) {
          detail = `statement unreadable: ${this.message(err)}`;
        }
      } else {
        detail = 'no SafeHaven account to read a statement from';
      }
    }

    if (sessionId) {
      try {
        const answer = (await this.safeHavenService
          .transfers()
          .getStatus({ sessionId })) as unknown as Record<string, unknown>;
        const raw = statusFromQuery(answer);
        return { status: normaliseStatus(raw), rawStatus: raw, answer, sessionId, foundOnStatement: !!line, detail };
      } catch (err) {
        return { status: 'pending', rawStatus: 'unknown', answer: null, sessionId, foundOnStatement: !!line, detail: this.message(err) };
      }
    }

    // No session id anywhere. The sandbox (and maybe live, one day) finds it by our reference.
    try {
      const answer = (await this.safeHavenService
        .transfers()
        .getStatus({ paymentReference: input.reference })) as unknown as Record<string, unknown>;
      const raw = statusFromQuery(answer);
      const found = (answer?.sessionId as string | undefined) ?? null;
      return { status: normaliseStatus(raw), rawStatus: raw, answer, sessionId: found, foundOnStatement: false, detail };
    } catch (err) {
      const msg = this.message(err);
      if (NOT_FOUND.test(msg) && statementRead) {
        return {
          status: 'not_found',
          rawStatus: 'not found',
          answer: null,
          sessionId: null,
          foundOnStatement: false,
          detail: `SafeHaven has no record of ${input.reference} and no statement line names it`,
        };
      }
      return { status: 'pending', rawStatus: 'unknown', answer: null, sessionId: null, foundOnStatement: false, detail: detail || msg };
    }
  }

  /** The statement line whose narration names `reference` as its own payment reference. */
  async findOnStatement(
    accountId: string,
    reference: string,
    side: 'Debit' | 'Credit',
    at: Date,
    until?: Date,
  ): Promise<StatementEntry | undefined> {
    const fromDate = new Date(at.getTime() - DAY).toISOString().slice(0, 10);
    const end = Math.max(at.getTime() + 3 * DAY, until ? until.getTime() + DAY : 0);
    const toDate = new Date(end).toISOString().slice(0, 10);
    for (let page = 0; page < 10; page++) {
      const batch = await this.safeHavenService
        .accounts()
        .getStatement(accountId, { page, limit: 100, fromDate, toDate, type: side });
      // "<kind>|<narration>|<paymentReference>|<name>": an exact segment, so a
      // fee sweep naming the transfer ("BridgePay Fee Sweep: BPT-DR-…") doesn't match it.
      const hit = batch.find((l) => (l.narration ?? '').split('|').some((s) => s.trim() === reference));
      if (hit) return hit;
      if (batch.length < 100) return undefined;
    }
    this.logger.warn(`Statement search for ${reference} stopped after 1,000 lines`);
    return undefined;
  }

  private async accountIdOf(userId?: string | null): Promise<string | null> {
    if (!userId) return null;
    const account = await this.accountModel.findOne({ user_id: userId }).select('safehaven_id').lean();
    return (account?.safehaven_id as string | undefined) ?? null;
  }

  private message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }
}
