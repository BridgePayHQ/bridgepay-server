import { ConfigService } from '@nestjs/config';

/**
 * Savings rules. The defaults are the suggestions in
 * SAVINGS_IMPLEMENTATION_PLAN.md §1 (D1–D6); confirm or change them there.
 * The apps read these from GET /savings/config and never hardcode them.
 */

/** D1: lengths offered for a Locked plan, in days. */
export const LOCK_DAY_OPTIONS = [30, 60, 90, 180, 365];
/** D1: a custom maturity date must be at least this many days ahead. */
export const MIN_LOCK_DAYS = 30;
/** D1: and no more than this. */
export const MAX_LOCK_DAYS = 5 * 365;

/**
 * D2: early-break penalty in basis points (250 = 2.5%). Snapshotted on each
 * Locked plan when it is created, so changing it only affects new plans.
 */
export const DEFAULT_PENALTY_BPS = 250;
/** D2: minimum penalty, ₦50. */
export const MIN_PENALTY_KOBO = 5_000;
/** How long a break quote stays valid. */
export const BREAK_QUOTE_TTL_MS = 5 * 60 * 1_000;

/** D5: auto-save pauses after this many skipped runs in a row. */
export const AUTO_SAVE_MAX_SKIPS = 3;
/** D5: auto-save runs at this hour, Lagos time. */
export const AUTO_SAVE_HOUR_LAGOS = 8;

/** D6: limits. */
export const MAX_OPEN_PLANS = 10;
export const MIN_MOVE_KOBO = 10_000; // ₦100
export const MAX_TARGET_KOBO = 100_000_000_000; // ₦1bn, a sanity cap
export const MIN_KYC_TIER = 1;

/**
 * Version of the savings terms a user accepts for each Locked plan (stored on
 * the plan as the record of what they agreed to). Change it whenever
 * DRAFT_TERMS_TEXT changes. Later both will be set from the admin dashboard.
 */
export const DEFAULT_TERMS_VERSION = '2026-11-draft';

/**
 * Placeholder terms. Must be replaced with the text approved by SafeHaven
 * and the lawyer before launch (compliance gate, plan §1).
 */
export const DRAFT_TERMS_TEXT =
  'Savings goals are part of the balance of your own account with Safe Haven ' +
  'Microfinance Bank. BridgePay sets money aside in a goal on your instruction; ' +
  'it is not a deposit with BridgePay and earns no interest. A Locked goal ' +
  'cannot be withdrawn before its maturity date except by breaking it early, ' +
  'which costs the penalty shown before you confirm. At maturity the money ' +
  'returns to your available balance automatically.';

export interface SavingsSettings {
  enabled: boolean;
  allowlist: string[];
  penaltyBps: number;
  termsVersion: string;
}

/** Reads the env switches (plan §4.6 "Config"). */
export function readSavingsSettings(config: ConfigService): SavingsSettings {
  return {
    enabled: config.get<string>('SAVINGS_ENABLED') === 'true',
    allowlist: (config.get<string>('SAVINGS_ALLOWLIST') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
    penaltyBps: DEFAULT_PENALTY_BPS,
    termsVersion: DEFAULT_TERMS_VERSION,
  };
}

/**
 * Whether new plans and deposits are open to this user (D10). An empty
 * allowlist with the flag on means everyone. The kill switch only blocks
 * money going in: withdrawals, maturity payouts and breaks always work.
 */
export function savingsOpenFor(
  settings: SavingsSettings,
  userId: string,
): boolean {
  if (!settings.enabled) return false;
  return settings.allowlist.length === 0 || settings.allowlist.includes(userId);
}

/** D2: whole kobo, at least the minimum, never more than the balance. */
export function breakPenaltyKobo(
  balanceKobo: number,
  penaltyBps: number,
  minKobo: number,
): number {
  if (balanceKobo <= 0) return 0;
  const pct = Math.round((balanceKobo * penaltyBps) / 10_000);
  return Math.min(balanceKobo, Math.max(minKobo, pct));
}

// ─── Lagos time ────────────────────────────────────────────────────────────
// Africa/Lagos is UTC+1 all year (no daylight saving), so a fixed offset is exact.

const LAGOS_OFFSET_MS = 60 * 60 * 1_000;
const DAY_MS = 24 * 60 * 60 * 1_000;

/** The Lagos calendar date of an instant, as YYYY-MM-DD. */
export function lagosDate(at: Date): string {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** 00:00 Lagos time on the Lagos day `days` after `at`. */
export function lagosStartOfDay(at: Date, days = 0): Date {
  const local = new Date(at.getTime() + LAGOS_OFFSET_MS);
  local.setUTCHours(0, 0, 0, 0);
  return new Date(local.getTime() + days * DAY_MS - LAGOS_OFFSET_MS);
}

/** Parses YYYY-MM-DD as 00:00 Lagos time that day. */
export function lagosMidnightOf(date: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const utcMidnight = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(utcMidnight.getTime())) return null;
  return new Date(utcMidnight.getTime() - LAGOS_OFFSET_MS);
}

/** Whole Lagos days from `from` to `to` (both taken at the start of their day). */
export function lagosDaysBetween(from: Date, to: Date): number {
  return Math.round(
    (lagosStartOfDay(to).getTime() - lagosStartOfDay(from).getTime()) / DAY_MS,
  );
}

/**
 * The next auto-save run strictly after `after`, at AUTO_SAVE_HOUR_LAGOS.
 * WEEKLY `day` is 0 (Sunday) – 6; MONTHLY `day` is 1 – 28.
 */
export function nextAutoSaveRun(
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY',
  day: number | null,
  after: Date,
): Date {
  const runOn = (d: Date) =>
    new Date(lagosStartOfDay(d).getTime() + AUTO_SAVE_HOUR_LAGOS * 3_600_000);

  for (let i = 0; i <= 62; i++) {
    const candidate = runOn(new Date(after.getTime() + i * DAY_MS));
    if (candidate.getTime() <= after.getTime()) continue;
    const local = new Date(candidate.getTime() + LAGOS_OFFSET_MS);
    if (frequency === 'DAILY') return candidate;
    if (frequency === 'WEEKLY' && local.getUTCDay() === (day ?? 1)) {
      return candidate;
    }
    if (frequency === 'MONTHLY' && local.getUTCDate() === (day ?? 1)) {
      return candidate;
    }
  }
  // Unreachable for valid input; fall back to a day later.
  return runOn(new Date(after.getTime() + DAY_MS));
}
