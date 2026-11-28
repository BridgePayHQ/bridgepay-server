/**
 * BridgePay's fee schedule: what the admin dashboard edits (Pricing page) and
 * every fee calculation reads (merchants/transfer-pricing.ts). All amounts
 * are whole kobo; rates are basis points (100 = 1%).
 *
 * Two kinds of figure, kept apart on purpose:
 *  - BridgePay's fees (`interbank_bridgepay_fee`, `book_transfer`, `gift`):
 *    BridgePay's own price. What is set here is exactly what is charged.
 *  - The bank partner's charge (`bank_charge_estimate`): SafeHaven charges
 *    it itself and its answer is what is booked for personal transfers. This
 *    estimate is only used to hold enough money before sending, to show the
 *    expected total, and on business transfers, where it is taken from the
 *    purpose at quote time. Keep it in line with SafeHaven's published fees.
 */

/** One amount band: applies up to and including `up_to_kobo` (null = no top). */
export interface FeeBand {
  up_to_kobo: number | null;
  fee_kobo: number;
}

export interface BankChargeBand {
  up_to_kobo: number | null;
  fee_kobo: number;
  /** VAT on the bank partner's fee (7.5%), as the sheet rounds it. */
  vat_kobo: number;
}

export interface PricingSchedule {
  /**
   * BridgePay's fee on a transfer to another bank, by the sender's tier (a
   * personal user's KYC tier; a business's account level). A tier whose
   * bands stop short (Tier 1 and 2 end at their transfer limits) uses Tier
   * 3's bands above its top.
   */
  interbank_bridgepay_fee: {
    tier_1: FeeBand[];
    tier_2: FeeBand[];
    tier_3: FeeBand[];
  };
  /** The bank partner's fee + VAT on a transfer to another bank (an estimate). */
  bank_charge_estimate: BankChargeBand[];
  /** BridgePay to BridgePay: free up to `free_up_to_kobo`, then `fee_kobo`. */
  book_transfer: { free_up_to_kobo: number; fee_kobo: number };
  /** A gift from the BridgePay app to an organisation: the donor pays it. */
  gift: { rate_bps: number; cap_kobo: number };
}

const NAIRA = 100;
const THOUSAND = 1_000 * NAIRA;
const MILLION = 1_000_000 * NAIRA;

/**
 * The pricing sheet as of 28 Nov 2026. Seeds the first version in the
 * database, and is the fallback if the database's version can't be read.
 */
export const DEFAULT_SCHEDULE: PricingSchedule = {
  interbank_bridgepay_fee: {
    tier_1: [
      { up_to_kobo: 50 * THOUSAND, fee_kobo: 500 },
      { up_to_kobo: 200 * THOUSAND, fee_kobo: 1_000 },
    ],
    tier_2: [
      { up_to_kobo: 10 * THOUSAND, fee_kobo: 500 },
      { up_to_kobo: 50 * THOUSAND, fee_kobo: 1_000 },
      { up_to_kobo: MILLION, fee_kobo: 1_500 },
    ],
    tier_3: [
      { up_to_kobo: 10 * THOUSAND, fee_kobo: 500 },
      { up_to_kobo: 50 * THOUSAND, fee_kobo: 1_000 },
      { up_to_kobo: MILLION, fee_kobo: 1_500 },
      { up_to_kobo: 2_500_000 * NAIRA, fee_kobo: 2_500 },
      { up_to_kobo: null, fee_kobo: 3_000 },
    ],
  },
  bank_charge_estimate: [
    { up_to_kobo: MILLION, fee_kobo: 1_000, vat_kobo: 75 },
    { up_to_kobo: 2_500_000 * NAIRA, fee_kobo: 2_500, vat_kobo: 188 },
    { up_to_kobo: null, fee_kobo: 5_000, vat_kobo: 375 },
  ],
  book_transfer: { free_up_to_kobo: 1_000 * NAIRA, fee_kobo: 500 },
  gift: { rate_bps: 100, cap_kobo: 200 * NAIRA },
};

/**
 * Ceilings no version may pass, whoever approves it: the highest figure each
 * fee has on the pricing sheet (28 Nov 2026). Admins can lower a fee or move
 * its bands, but not charge more than the sheet's highest price; raising a
 * ceiling takes a code change on purpose. These cap what can be saved; they
 * are never charged (if prices can't be read, DEFAULT_SCHEDULE applies).
 */
export const HARD_LIMITS = {
  /** BridgePay's interbank fee: ₦30 (Tier 3, ₦2.5M – ₦25M). */
  interbank_fee_kobo: 30 * NAIRA,
  /** The bank partner's fee: ₦50 (₦2.5M – ₦25M), VAT on top. */
  bank_fee_kobo: 50 * NAIRA,
  /** BridgePay to BridgePay: ₦5. */
  book_fee_kobo: 5 * NAIRA,
  /** The free allowance between BridgePay accounts (not a price): ₦1M. */
  book_free_up_to_kobo: MILLION,
  /** The gift fee: 1%, capped at ₦200. */
  gift_rate_bps: 100,
  gift_cap_kobo: 200 * NAIRA,
  /** Bands per list. */
  bands: 20,
} as const;

const isWholeKobo = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0;

/**
 * Checks one band list: increasing tops, whole kobo, fees within `maxFee`,
 * and (when `openEnded`) a last band with no top, so every amount is priced.
 */
function checkBands(
  path: string,
  bands: unknown,
  maxFee: number,
  openEnded: boolean,
  errors: string[],
  withVat = false,
): void {
  if (!Array.isArray(bands) || bands.length === 0) {
    errors.push(`${path}: at least one band is needed.`);
    return;
  }
  if (bands.length > HARD_LIMITS.bands) {
    errors.push(`${path}: at most ${HARD_LIMITS.bands} bands.`);
  }
  let previousTop = 0;
  bands.forEach((raw: unknown, i) => {
    const band = (raw ?? {}) as Record<string, unknown>;
    const where = `${path}[${i}]`;
    const top = band.up_to_kobo;
    const isLast = i === bands.length - 1;
    if (top === null) {
      if (!isLast)
        errors.push(`${where}: only the last band can be open-ended.`);
    } else if (!isWholeKobo(top) || top <= previousTop) {
      errors.push(
        `${where}: "up to" must be a whole number of kobo above the band before (${previousTop}).`,
      );
    } else {
      previousTop = top;
    }
    if (!isWholeKobo(band.fee_kobo)) {
      errors.push(
        `${where}: the fee must be a whole number of kobo, 0 or more.`,
      );
    } else if (band.fee_kobo > maxFee) {
      errors.push(`${where}: the fee is above the ceiling of ${maxFee} kobo.`);
    }
    if (withVat) {
      const fee = isWholeKobo(band.fee_kobo) ? band.fee_kobo : 0;
      // 7.5%, allowing the sheet's rounding up by a kobo.
      const maxVat = Math.ceil(fee * 0.075) + 1;
      if (!isWholeKobo(band.vat_kobo) || band.vat_kobo > maxVat) {
        errors.push(
          `${where}: VAT must be a whole number of kobo, at most 7.5% of the fee (${maxVat}).`,
        );
      }
    }
  });
  if (openEnded && (bands[bands.length - 1] as FeeBand)?.up_to_kobo !== null) {
    errors.push(
      `${path}: the last band must have no top, so every amount is priced.`,
    );
  }
}

/** Every problem with a schedule, in words an admin can act on; empty = valid. */
export function validateSchedule(input: unknown): string[] {
  const errors: string[] = [];
  const s = (input ?? {}) as Partial<PricingSchedule>;
  const interbank = (s.interbank_bridgepay_fee ?? {}) as Partial<
    PricingSchedule['interbank_bridgepay_fee']
  >;
  checkBands(
    'interbank_bridgepay_fee.tier_1',
    interbank.tier_1,
    HARD_LIMITS.interbank_fee_kobo,
    false,
    errors,
  );
  checkBands(
    'interbank_bridgepay_fee.tier_2',
    interbank.tier_2,
    HARD_LIMITS.interbank_fee_kobo,
    false,
    errors,
  );
  checkBands(
    'interbank_bridgepay_fee.tier_3',
    interbank.tier_3,
    HARD_LIMITS.interbank_fee_kobo,
    true,
    errors,
  );
  checkBands(
    'bank_charge_estimate',
    s.bank_charge_estimate,
    HARD_LIMITS.bank_fee_kobo,
    true,
    errors,
    true,
  );

  const book = (s.book_transfer ?? {}) as Partial<
    PricingSchedule['book_transfer']
  >;
  if (
    !isWholeKobo(book.free_up_to_kobo) ||
    book.free_up_to_kobo > HARD_LIMITS.book_free_up_to_kobo
  ) {
    errors.push(
      `book_transfer.free_up_to_kobo: a whole number of kobo up to ${HARD_LIMITS.book_free_up_to_kobo}.`,
    );
  }
  if (
    !isWholeKobo(book.fee_kobo) ||
    book.fee_kobo > HARD_LIMITS.book_fee_kobo
  ) {
    errors.push(
      `book_transfer.fee_kobo: a whole number of kobo up to ${HARD_LIMITS.book_fee_kobo}.`,
    );
  }

  const gift = (s.gift ?? {}) as Partial<PricingSchedule['gift']>;
  if (
    !isWholeKobo(gift.rate_bps) ||
    gift.rate_bps > HARD_LIMITS.gift_rate_bps
  ) {
    errors.push(
      `gift.rate_bps: whole basis points from 0 to ${HARD_LIMITS.gift_rate_bps} (${HARD_LIMITS.gift_rate_bps / 100}%).`,
    );
  }
  if (
    !isWholeKobo(gift.cap_kobo) ||
    gift.cap_kobo > HARD_LIMITS.gift_cap_kobo
  ) {
    errors.push(
      `gift.cap_kobo: a whole number of kobo up to ${HARD_LIMITS.gift_cap_kobo}.`,
    );
  }
  return errors;
}

/** Only the known fields, so nothing else is ever stored or served. */
export function normaliseSchedule(s: PricingSchedule): PricingSchedule {
  const bands = (list: FeeBand[]) =>
    list.map((b) => ({ up_to_kobo: b.up_to_kobo, fee_kobo: b.fee_kobo }));
  return {
    interbank_bridgepay_fee: {
      tier_1: bands(s.interbank_bridgepay_fee.tier_1),
      tier_2: bands(s.interbank_bridgepay_fee.tier_2),
      tier_3: bands(s.interbank_bridgepay_fee.tier_3),
    },
    bank_charge_estimate: s.bank_charge_estimate.map((b) => ({
      up_to_kobo: b.up_to_kobo,
      fee_kobo: b.fee_kobo,
      vat_kobo: b.vat_kobo,
    })),
    book_transfer: {
      free_up_to_kobo: s.book_transfer.free_up_to_kobo,
      fee_kobo: s.book_transfer.fee_kobo,
    },
    gift: { rate_bps: s.gift.rate_bps, cap_kobo: s.gift.cap_kobo },
  };
}
