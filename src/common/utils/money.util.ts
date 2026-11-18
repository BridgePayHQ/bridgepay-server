/**
 * Money unit helpers.
 *
 * BridgePay's ledger (wallet balances, transaction amounts, fee_kobo, merchant
 * and savings records) is stored in whole kobo. SafeHaven's API speaks naira,
 * possibly with decimals (e.g. fees: 10.75). Convert with these helpers at the
 * SafeHaven boundary and at the API response edge — never with an ad-hoc
 * `* 100` / `/ 100`, which is how mixed units crept into the transactions
 * collection.
 *
 * Raw SafeHaven payloads (audit logs, transactions.safehaven_request /
 * safehaven_response) are provider records and stay in naira, untouched.
 */

/** Naira (number or numeric string, may have decimals) → whole kobo. Non-numeric → 0. */
export function nairaToKobo(naira: unknown): number {
  const n = typeof naira === 'string' ? Number(naira) : (naira as number);
  if (typeof n !== 'number' || !Number.isFinite(n)) return 0;
  // Math.round on n * 100 absorbs float noise (10.75 * 100 = 1074.9999…).
  return Math.round(n * 100);
}

/** Whole kobo → naira. Non-numeric → 0. */
export function koboToNaira(kobo: unknown): number {
  const k = typeof kobo === 'string' ? Number(kobo) : (kobo as number);
  if (typeof k !== 'number' || !Number.isFinite(k)) return 0;
  return k / 100;
}

/**
 * MongoDB aggregation expression for a fee component in kobo.
 * Reads `fee_kobo.<field>` and falls back to `fee.<field>` (naira) × 100 for
 * rows written before fee_kobo existed.
 */
export function feeKoboExpr(field: FeeField): Record<string, unknown> {
  return {
    $ifNull: [
      `$fee_kobo.${field}`,
      { $round: [{ $multiply: [{ $ifNull: [`$fee.${field}`, 0] }, 100] }, 0] },
    ],
  };
}

export type FeeField =
  | 'bridgepay_fee'
  | 'vat'
  | 'total_bridgepay'
  | 'safehaven_fee'
  | 'safehaven_vat'
  | 'safehaven_stamp_duty';

export const FEE_FIELDS: readonly FeeField[] = [
  'bridgepay_fee',
  'vat',
  'total_bridgepay',
  'safehaven_fee',
  'safehaven_vat',
  'safehaven_stamp_duty',
];

export type FeeNaira = Record<FeeField, number>;
export type FeeKobo = Record<FeeField, number>;

/** Convert a naira fee breakdown to its whole-kobo counterpart. */
export function feeToKobo(fee: Partial<FeeNaira> | null | undefined): FeeKobo {
  const out = {} as FeeKobo;
  for (const f of FEE_FIELDS) out[f] = nairaToKobo(fee?.[f] ?? 0);
  return out;
}

/**
 * Whole kobo → display string with exactly 2 decimals, no currency symbol
 * (callers prepend ₦ or "NGN "). e.g. 94020 → "940.20", 123450 → "1,234.50".
 */
export function formatKobo(kobo: unknown): string {
  return koboToNaira(kobo).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Like formatKobo, but whole-naira amounts drop the ".00" (merchant wording):
 * 500000 → "5,000", 500050 → "5,000.50". Never shows a single decimal digit.
 */
export function formatKoboCompact(kobo: unknown): string {
  const k = Math.round(Number(kobo) || 0);
  if (k % 100 === 0) {
    return koboToNaira(k).toLocaleString('en-NG', { maximumFractionDigits: 0 });
  }
  return formatKobo(k);
}
