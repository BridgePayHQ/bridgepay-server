import { BadRequestException } from '@nestjs/common';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { nairaToKobo } from '@common/utils/money.util';
import { chargesFromAnswer } from '../transfers/safehaven-charges';
import type { WithdrawalSafeHavenCharges } from './schemas/withdrawal.schema';

/**
 * What a failed call to the bank tells us about the money.
 *
 *  - `rejected`: the bank answered and refused. Nothing was paid.
 *  - `not_sent`: the request never reached the bank. Nothing was paid.
 *  - `unknown`:  the request went out and no usable answer came back (a
 *    timeout, a dropped connection, a 5xx). The payment may have happened.
 *
 * Refund policy (agreed 29 Sep 2026): money is returned only when nothing
 * was paid. An `unknown` outcome is never refunded automatically, because a
 * transfer that did go through would then have been paid twice.
 */
export type ProviderFailure = 'rejected' | 'not_sent' | 'unknown';

/** The connection was never made, so no request left this machine. */
const NEVER_CONNECTED =
  /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH/;

/** SafeHaven's answer to a payment reference it has already accepted. */
const DUPLICATE =
  /duplicate|already (?:exists|been processed|been used|processed|submitted|used)|exists already/i;

/**
 * Classifies an error thrown by the SafeHaven client (see the interceptors
 * in common/http/safehaven/safehaven.service.ts for what it throws when).
 * Anything it does not recognise is `unknown`, the safe side.
 */
export function classifyProviderFailure(err: unknown): ProviderFailure {
  if (err instanceof BadRequestException) {
    // Our payment references are unique per payout, so SafeHaven can only
    // call one a duplicate if an earlier attempt with it got through. That
    // happens when the client's automatic retry follows a timeout: the
    // first request was accepted, its answer was lost, and the retry is
    // turned away. The payout may well have been paid.
    if (DUPLICATE.test(err.message)) return 'unknown';
    // HTTP 400, or an error statusCode inside a 200 envelope: an explicit "no".
    return 'rejected';
  }

  if (err instanceof ProviderException) {
    // 401 / 403: the bank would not look at the request at all.
    if (err.errorCode === ErrorCodes.UNAUTHORIZED) return 'rejected';
    const details = err.details as { originalError?: unknown } | undefined;
    const original =
      typeof details?.originalError === 'string' ? details.originalError : '';
    if (NEVER_CONNECTED.test(original)) return 'not_sent';
    // axios: "Request failed with status code 422".
    const status = Number(/status code (\d{3})/.exec(original)?.[1]);
    // 409 Conflict: the reference is already known — an earlier attempt
    // may have gone through.
    if (status === 409 || DUPLICATE.test(original)) return 'unknown';
    // 408 is a timeout in disguise; every other 4xx is a refusal.
    if (status >= 400 && status < 500 && status !== 408) return 'rejected';
    return 'unknown';
  }

  if (err instanceof Error && NEVER_CONNECTED.test(err.message)) {
    return 'not_sent';
  }
  return 'unknown';
}

/**
 * Thrown in place of the bank's error when a transfer request got no
 * definite answer, so callers can tell "hold the money" from "give it back".
 */
export class UnconfirmedTransferError extends Error {
  constructor(readonly cause: unknown) {
    super(
      cause instanceof Error
        ? cause.message
        : 'No answer from the bank for a transfer request',
    );
    this.name = 'UnconfirmedTransferError';
  }
}

/** SafeHaven's transaction status query, as it answers (TQS). */
export interface StatusQueryAnswer {
  /** Some answers carry a status word ("Completed", "Failed", …). */
  status?: string;
  /** NIP response code: "00" approved; "09" still in progress; others vary. */
  responseCode?: string;
}

/**
 * The status to act on from a status-query answer. A status word wins;
 * otherwise only NIP "00" (approved) settles anything, as completed. Every
 * other code keeps the payout open: an uncertain answer never refunds,
 * because a transfer that did go through would then be paid twice. Open
 * payouts go to review after 24 hours.
 */
export function statusFromQuery(
  answer: StatusQueryAnswer | null | undefined,
): string {
  if (answer?.status) return answer.status;
  if (answer?.responseCode === '00') return 'completed';
  return 'pending';
}

/**
 * SafeHaven's own charges (fee, VAT, stamp duty) from its answer to a
 * transfer request or a status query, in kobo; null when the answer carries
 * none of them. Reads them as the personal app does (chargesFromAnswer).
 */
export function safeHavenChargesKobo(
  answer: unknown,
): WithdrawalSafeHavenCharges | null {
  if (!answer || typeof answer !== 'object') return null;
  const charges = chargesFromAnswer(answer as Record<string, unknown>);
  if (!charges) return null;
  return {
    fee_kobo: nairaToKobo(charges.fees_naira),
    vat_kobo: nairaToKobo(charges.vat_naira),
    stamp_duty_kobo: nairaToKobo(charges.stamp_duty_naira),
  };
}
