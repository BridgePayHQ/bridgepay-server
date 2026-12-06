import { randomBytes, randomInt } from 'crypto';

/**
 * A pocket's share link: a public page anyone can open, without the app,
 * showing the organisation's account number to pay into.
 *
 * Every pocket of an organisation shares one account number, so a transfer
 * alone doesn't say which pocket it is for. The page gives the payer a
 * short code to put in the transfer's narration ("BP-7K2QXM"); a transfer
 * carrying it is booked to that pocket, any other goes to General.
 */

/** Letters and digits that can't be mistaken for one another (no 0 O 1 I L). */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
export const SHARE_CODE_PREFIX = 'BP-';

/** Where the public page lives when PAY_LINK_BASE_URL isn't set. */
export const DEFAULT_PAY_LINK_BASE_URL = 'https://bridgepay.com.ng/pay';

/** The secret in the link: 128 random bits, URL-safe. */
export function newShareToken(): string {
  return randomBytes(16).toString('base64url');
}

export function isShareToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

/** The narration code, e.g. "BP-7K2QXM". Unique within an organisation. */
export function newShareCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  }
  return `${SHARE_CODE_PREFIX}${code}`;
}

/**
 * Every share code a narration could be carrying, as stored. Banks change
 * the case and payers drop the hyphen or use a space, so all of
 * "bp-7k2qxm", "BP7K2QXM" and "BP 7K2QXM" are read. A match is only a
 * candidate: it counts once a pocket of that organisation has the code.
 */
export function shareCodesIn(narration: string | null | undefined): string[] {
  if (!narration) return [];
  const found = new Set<string>();
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])BP[-\\s]?([${CODE_ALPHABET}]{${CODE_LENGTH}})(?![A-Za-z0-9])`,
    'gi',
  );
  for (const match of narration.matchAll(pattern)) {
    found.add(`${SHARE_CODE_PREFIX}${match[1].toUpperCase()}`);
  }
  return [...found];
}

export function payLinkUrl(base: string | null | undefined, token: string): string {
  const root = (base?.trim() || DEFAULT_PAY_LINK_BASE_URL).replace(/\/+$/, '');
  return `${root}/${token}`;
}

/** The box an organisation frames on its own website: the pay page's address plus /embed. */
export function payLinkEmbedUrl(
  base: string | null | undefined,
  token: string,
): string {
  return `${payLinkUrl(base, token)}/embed`;
}

/** The most a target may be: ₦100 billion. */
export const PROGRESS_TARGET_MAX_KOBO = 10_000_000_000_000;

/**
 * How far along a pocket is, as a whole percentage rounded down, so 99.9%
 * never reads as done. Over 100 when more than the target came in; null
 * without a target.
 */
export function progressPercent(
  raisedKobo: number,
  targetKobo: number | null | undefined,
): number | null {
  if (!targetKobo || targetKobo <= 0) return null;
  return Math.floor((Math.max(0, raisedKobo) * 100) / targetKobo);
}
