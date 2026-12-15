/**
 * BridgePay's fee schedule: the one place every price lives. The admin
 * dashboard's Pricing page edits it (a proposal, then a Super Admin's
 * approval), and every fee calculation reads it through PricingService.
 * Personal and business banking share it. Naira amounts are whole kobo, US
 * dollar amounts whole cents; rates are basis points (100 = 1%).
 *
 * Two kinds of figure, kept apart on purpose:
 *  - BridgePay's own prices: what is set here is exactly what is charged.
 *  - The bank partner's charges (`bank_charge_estimate`, `stamp_duty`,
 *    `inflow.bank_partner_notice`): SafeHaven takes them itself and its
 *    answer is what is booked. These are only estimates, to hold enough
 *    money before sending and to show the expected total.
 *
 * Every product on the pricing sheet is here, including the ones not yet
 * launched (`status: 'coming_soon'`): their prices can be set ahead, and
 * nothing charges them until they are built.
 *
 * There are no ceilings: any price a Super Admin approves goes. The checks
 * below only refuse schedules that can't be worked out (a band list out of
 * order, a negative fee, a rate over 100%).
 */

/** Whether a product is live. Coming-soon prices are kept but never charged. */
export type ProductStatus = 'active' | 'coming_soon';
export const PRODUCT_STATUSES: ProductStatus[] = ['active', 'coming_soon'];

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

/** A band charging a flat fee plus a rate of the amount. */
export interface RateBand {
  up_to_kobo: number | null;
  fee_kobo: number;
  rate_bps: number;
}

/**
 * A product's fee: a flat part plus a rate of the amount, held between a
 * minimum and a cap (null = no cap). In kobo for NGN, cents for USD.
 */
export interface ProductFee {
  status: ProductStatus;
  currency: 'NGN' | 'USD';
  flat_minor: number;
  rate_bps: number;
  min_minor: number;
  cap_minor: number | null;
}

/** A Payment Assistant fee tier, in US dollars (as requests are priced). */
export interface AssistantFeeTier {
  min: number;
  /** Null = no top. */
  max: number | null;
  type: 'flat' | 'percent';
  /** Dollars when flat; percent of the request when percent. */
  fee: number;
}

/** A bill type's commission and the customer's part of it. */
export interface BillCategory {
  /** The commission the sheet expects from the bank, for estimates only. */
  expected_commission_bps: number;
  /** The customer's part of the commission (cashback), out of 10,000. */
  customer_share_bps: number;
}

export const BILL_CATEGORIES = [
  'airtime',
  'data',
  'cable',
  'electricity',
] as const;
export type BillCategoryKey = (typeof BILL_CATEGORIES)[number];

/** One tier's limits, in kobo. */
export interface TierLimits {
  /** The most one transfer can be. */
  single_kobo: number;
  /** The most that can be sent in a day (UTC). */
  daily_kobo: number;
  /** The most the account can hold; null = no limit. */
  max_balance_kobo: number | null;
}

/** Personal KYC tiers 0-3 and business account levels 1-3. */
export const LIMIT_TIERS = [
  'tier_0',
  'tier_1',
  'tier_2',
  'tier_3',
  'business_1',
  'business_2',
  'business_3',
] as const;
export type LimitTier = (typeof LIMIT_TIERS)[number];

export const CARD_PRODUCTS = [
  'branded_physical_ngn',
  'branded_virtual_ngn',
  'branded_physical_usd',
  'branded_virtual_usd',
  'normal_physical_ngn',
  'usage',
] as const;
export type CardProduct = (typeof CARD_PRODUCTS)[number];

export const INTERNATIONAL_CORRIDORS = [
  'papps',
  'fintech_infra',
  'swift',
  'ach_rtp',
  'fedwire',
  'crypto',
] as const;
export type InternationalCorridor = (typeof INTERNATIONAL_CORRIDORS)[number];

export interface PricingSchedule {
  /** Money coming in (funding a wallet or business account). */
  inflow: {
    /** BridgePay's own fee on money received (the sheet: none). */
    bridgepay: ProductFee;
    /**
     * What the bank partner takes from money received, shown to customers
     * before they fund. SafeHaven takes it itself; never charged by us.
     */
    bank_partner_notice: RateBand[];
  };
  /** Funding with a card. */
  card_funding: ProductFee;
  /** Collection links: BridgePay's fee, borne by the payer. */
  payment_links: {
    ngn_transfer: ProductFee;
    ngn_card: ProductFee;
    usd: ProductFee;
  };
  /** Tap n' Pay collections. */
  tap_n_pay: ProductFee;
  /** A gift from the BridgePay app to an organisation: the donor pays it. */
  gift: { status: ProductStatus; rate_bps: number; cap_kobo: number };
  /**
   * BridgePay's fee on a transfer to another bank, by the sender's tier (a
   * personal user's KYC tier; a business's account level). A tier whose
   * bands stop short uses Tier 3's bands above its top.
   */
  interbank_bridgepay_fee: {
    tier_1: FeeBand[];
    tier_2: FeeBand[];
    tier_3: FeeBand[];
  };
  /** The bank partner's fee + VAT on a transfer to another bank (an estimate). */
  bank_charge_estimate: BankChargeBand[];
  /** Stamp duty on a transfer from `from_kobo` up (an estimate; SafeHaven takes it). */
  stamp_duty: { from_kobo: number; fee_kobo: number };
  /** BridgePay to BridgePay: free up to `free_up_to_kobo`, then `fee_kobo`. */
  book_transfer: { free_up_to_kobo: number; fee_kobo: number };
  /** Payment Assistant: the service fee, VAT on it, and the assistant's commission. */
  payment_assistant: {
    status: ProductStatus;
    tiers: AssistantFeeTier[];
    /** VAT on the service fee. */
    vat_bps: number;
    /** The assistant's share of the service fee on a fulfilled request. */
    assistant_commission_bps: number;
  };
  /** Bills: the commission is shared between the customer (cashback) and BridgePay. */
  bills: {
    status: ProductStatus;
    cashback_enabled: boolean;
    /** The customer's share for a bill type not listed. */
    default_customer_share_bps: number;
    categories: Record<BillCategoryKey, BillCategory>;
    /** By provider ("airtime:mtn"), the customer's share out of 10,000. */
    provider_overrides: Record<string, number>;
  };
  /** Card issuing and use. */
  cards: Record<CardProduct, ProductFee>;
  /** International transfers: BridgePay's fee on each corridor. */
  international: Record<InternationalCorridor, ProductFee> & {
    /** USD sent through a bank: BridgePay's margin on top of the bank's cost. */
    usd_via_banks: {
      status: ProductStatus;
      /** Bands in US cents. */
      margin_bands: { up_to_cents: number | null; rate_bps: number }[];
      vat_bps: number;
    };
  };
  /**
   * Referral commission: a share of BridgePay's fee on the referred
   * account's interbank transfers. The months are fixed on a referral when
   * it starts, so a change applies to new referrals only.
   */
  referral: {
    first_rate_bps: number;
    first_months: number;
    second_rate_bps: number;
    /** When commission stops, counted from the start (not after the first period). */
    ends_after_months: number;
  };
  /** Transfer limits of each tier. */
  transfer_limits: Record<LimitTier, TierLimits>;
}

const NAIRA = 100;
const THOUSAND = 1_000 * NAIRA;
const MILLION = 1_000_000 * NAIRA;
const DOLLAR = 100;

const fee = (
  status: ProductStatus,
  p: Partial<Omit<ProductFee, 'status'>> = {},
): ProductFee => ({
  status,
  currency: p.currency ?? 'NGN',
  flat_minor: p.flat_minor ?? 0,
  rate_bps: p.rate_bps ?? 0,
  min_minor: p.min_minor ?? 0,
  cap_minor: p.cap_minor ?? null,
});

const interbankBands = (): FeeBand[] => [
  { up_to_kobo: 5 * THOUSAND, fee_kobo: 5 * NAIRA },
  { up_to_kobo: 10 * THOUSAND, fee_kobo: 10 * NAIRA },
  { up_to_kobo: 50 * THOUSAND, fee_kobo: 15 * NAIRA },
  { up_to_kobo: 200 * THOUSAND, fee_kobo: 20 * NAIRA },
  { up_to_kobo: MILLION, fee_kobo: 25 * NAIRA },
  { up_to_kobo: 2_500_000 * NAIRA, fee_kobo: 39 * NAIRA },
  { up_to_kobo: null, fee_kobo: 47 * NAIRA },
];

/** Personal tiers: the PRD (v1), section 4. Business levels: tier.defaults.ts. */
const DEFAULT_LIMITS: Record<LimitTier, TierLimits> = {
  tier_0: {
    single_kobo: 10 * THOUSAND,
    daily_kobo: 20 * THOUSAND,
    max_balance_kobo: 100 * THOUSAND,
  },
  tier_1: {
    single_kobo: 50 * THOUSAND,
    daily_kobo: 200 * THOUSAND,
    max_balance_kobo: 300 * THOUSAND,
  },
  tier_2: {
    single_kobo: 500 * THOUSAND,
    daily_kobo: 3 * MILLION,
    max_balance_kobo: 5 * MILLION,
  },
  tier_3: {
    single_kobo: 2_500_000 * NAIRA,
    daily_kobo: 10 * MILLION,
    max_balance_kobo: null,
  },
  business_1: {
    single_kobo: 500 * THOUSAND,
    daily_kobo: 500 * THOUSAND,
    max_balance_kobo: null,
  },
  business_2: {
    single_kobo: 2 * MILLION,
    daily_kobo: 10 * MILLION,
    max_balance_kobo: null,
  },
  business_3: {
    single_kobo: 5 * MILLION,
    daily_kobo: 100 * MILLION,
    max_balance_kobo: null,
  },
};

/**
 * The pricing sheet of 15 Dec 2026 ("Pricing Sheet for BridgePay's Services
 * and Products"). Seeds the first version in a new database, is proposed for
 * approval on a database priced before it, and is the fallback if the
 * database can't be read.
 */
export const DEFAULT_SCHEDULE: PricingSchedule = {
  inflow: {
    bridgepay: fee('active'),
    bank_partner_notice: [
      { up_to_kobo: 1_000 * NAIRA, fee_kobo: 5 * NAIRA, rate_bps: 0 },
      { up_to_kobo: 10 * THOUSAND, fee_kobo: 0, rate_bps: 50 },
      { up_to_kobo: null, fee_kobo: 50 * NAIRA, rate_bps: 0 },
    ],
  },
  card_funding: fee('coming_soon', { rate_bps: 150, cap_minor: 2_000 * NAIRA }),
  payment_links: {
    ngn_transfer: fee('active', { rate_bps: 120, cap_minor: 1_000 * NAIRA }),
    // The sheet's total is 1.7% capped at ₦2,500, the card processor's part
    // included; BridgePay's own part is 0.2%.
    ngn_card: fee('coming_soon', { rate_bps: 20 }),
    // Total 4.5% with the processor's 3.9% + ₦100; BridgePay's part 0.6%.
    usd: fee('coming_soon', { currency: 'USD', rate_bps: 60 }),
  },
  tap_n_pay: fee('coming_soon'),
  gift: { status: 'active', rate_bps: 100, cap_kobo: 500 * NAIRA },
  interbank_bridgepay_fee: {
    tier_1: interbankBands(),
    tier_2: interbankBands(),
    tier_3: interbankBands(),
  },
  bank_charge_estimate: [
    { up_to_kobo: MILLION, fee_kobo: 10 * NAIRA, vat_kobo: 75 },
    { up_to_kobo: 2_500_000 * NAIRA, fee_kobo: 25 * NAIRA, vat_kobo: 188 },
    { up_to_kobo: null, fee_kobo: 50 * NAIRA, vat_kobo: 375 },
  ],
  stamp_duty: { from_kobo: 10 * THOUSAND, fee_kobo: 50 * NAIRA },
  book_transfer: { free_up_to_kobo: 5 * THOUSAND, fee_kobo: 10 * NAIRA },
  payment_assistant: {
    status: 'active',
    tiers: [
      { min: 1, max: 99.99, type: 'flat', fee: 3 },
      { min: 100, max: 299.99, type: 'flat', fee: 5 },
      { min: 300, max: 499.99, type: 'percent', fee: 2 },
      { min: 500, max: 999.99, type: 'percent', fee: 1.5 },
      { min: 1000, max: null, type: 'percent', fee: 1 },
    ],
    vat_bps: 750,
    assistant_commission_bps: 2_500,
  },
  bills: {
    status: 'active',
    cashback_enabled: true,
    default_customer_share_bps: 5_000,
    // Airtime, data: 3%, 1.5% to the customer. Cable: 1.5%, 0.7% to the
    // customer (7/15). Electricity: 0.8–1.3%, half to the customer.
    categories: {
      airtime: { expected_commission_bps: 300, customer_share_bps: 5_000 },
      data: { expected_commission_bps: 300, customer_share_bps: 5_000 },
      cable: { expected_commission_bps: 150, customer_share_bps: 4_667 },
      electricity: { expected_commission_bps: 80, customer_share_bps: 5_000 },
    },
    provider_overrides: {},
  },
  cards: {
    branded_physical_ngn: fee('coming_soon'),
    branded_virtual_ngn: fee('coming_soon'),
    branded_physical_usd: fee('coming_soon'),
    branded_virtual_usd: fee('coming_soon'),
    normal_physical_ngn: fee('coming_soon'),
    usage: fee('coming_soon'),
  },
  international: {
    papps: fee('coming_soon'),
    fintech_infra: fee('coming_soon'),
    swift: fee('coming_soon', { currency: 'USD' }),
    ach_rtp: fee('coming_soon', { currency: 'USD' }),
    fedwire: fee('coming_soon', { currency: 'USD' }),
    crypto: fee('coming_soon'),
    usd_via_banks: {
      status: 'coming_soon',
      margin_bands: [
        { up_to_cents: 1_000 * DOLLAR, rate_bps: 100 },
        { up_to_cents: 5_000 * DOLLAR, rate_bps: 60 },
        { up_to_cents: 8_000 * DOLLAR, rate_bps: 60 },
        { up_to_cents: 13_000 * DOLLAR, rate_bps: 75 },
        { up_to_cents: null, rate_bps: 90 },
      ],
      vat_bps: 750,
    },
  },
  referral: {
    first_rate_bps: 1_000,
    first_months: 12,
    second_rate_bps: 500,
    ends_after_months: 24,
  },
  transfer_limits: DEFAULT_LIMITS,
};

/** The sections added on 15 Dec 2026; a version approved before lacks them. */
export type LaterSections = Omit<
  PricingSchedule,
  | 'interbank_bridgepay_fee'
  | 'bank_charge_estimate'
  | 'book_transfer'
  | 'transfer_limits'
  | 'gift'
>;

/**
 * What was charged before those sections were part of the schedule, so an
 * older version keeps meaning what it meant when it was approved. Bills and
 * the Payment Assistant lived in settings; PricingService reads those at
 * start-up and puts them over these.
 */
export const LEGACY_SECTIONS: LaterSections = {
  inflow: DEFAULT_SCHEDULE.inflow,
  card_funding: DEFAULT_SCHEDULE.card_funding,
  payment_links: {
    ...DEFAULT_SCHEDULE.payment_links,
    // 1.7%, at least ₦10, at most ₦200.
    ngn_transfer: fee('active', {
      rate_bps: 170,
      min_minor: 10 * NAIRA,
      cap_minor: 200 * NAIRA,
    }),
  },
  tap_n_pay: DEFAULT_SCHEDULE.tap_n_pay,
  stamp_duty: DEFAULT_SCHEDULE.stamp_duty,
  payment_assistant: DEFAULT_SCHEDULE.payment_assistant,
  bills: {
    status: 'active',
    cashback_enabled: true,
    default_customer_share_bps: 5_000,
    categories: {
      airtime: { expected_commission_bps: 300, customer_share_bps: 6_667 },
      data: { expected_commission_bps: 300, customer_share_bps: 6_667 },
      cable: { expected_commission_bps: 150, customer_share_bps: 5_333 },
      electricity: { expected_commission_bps: 80, customer_share_bps: 5_000 },
    },
    provider_overrides: {},
  },
  cards: DEFAULT_SCHEDULE.cards,
  international: DEFAULT_SCHEDULE.international,
  referral: {
    first_rate_bps: 1_000,
    first_months: 6,
    second_rate_bps: 500,
    ends_after_months: 12,
  },
};

/** True for a version approved before the 15 Dec 2026 sections existed. */
export function isLegacySchedule(input: unknown): boolean {
  return (
    !!input &&
    typeof input === 'object' &&
    (input as Partial<PricingSchedule>).payment_assistant === undefined
  );
}

/**
 * A stored version, completed: sections it predates are filled from
 * `legacy` (what was charged then), and limits from the code's limits.
 */
export function withLimits(
  input: unknown,
  legacy: LaterSections = LEGACY_SECTIONS,
): unknown {
  if (!input || typeof input !== 'object') return input;
  const out: Record<string, unknown> = { ...(input) };
  for (const [key, value] of Object.entries(legacy)) {
    if (out[key] === undefined) out[key] = structuredClone(value);
  }
  if (out.transfer_limits === undefined)
    out.transfer_limits = DEFAULT_SCHEDULE.transfer_limits;
  const gift = out.gift as Partial<PricingSchedule['gift']> | undefined;
  if (gift && typeof gift === 'object' && gift.status === undefined)
    out.gift = { status: 'active', ...gift };
  return out;
}

/** Bands per list, so a typo can't make a list of thousands. */
export const MAX_BANDS = 30;

const isWhole = (n: unknown): n is number =>
  typeof n === 'number' && Number.isInteger(n) && n >= 0;

const isRate = (n: unknown): n is number => isWhole(n) && n <= 10_000;

function checkStatus(path: string, v: unknown, errors: string[]): void {
  if (!PRODUCT_STATUSES.includes(v as ProductStatus)) {
    errors.push(`${path}.status: "active" or "coming_soon".`);
  }
}

function checkProductFee(path: string, raw: unknown, errors: string[]): void {
  if (!raw || typeof raw !== 'object') {
    errors.push(`${path}: missing.`);
    return;
  }
  const p = raw as Partial<ProductFee>;
  checkStatus(path, p.status, errors);
  if (p.currency !== 'NGN' && p.currency !== 'USD')
    errors.push(`${path}.currency: "NGN" or "USD".`);
  if (!isWhole(p.flat_minor))
    errors.push(`${path}.flat_minor: a whole amount, 0 or more.`);
  if (!isRate(p.rate_bps))
    errors.push(`${path}.rate_bps: whole basis points from 0 to 10000.`);
  if (!isWhole(p.min_minor))
    errors.push(`${path}.min_minor: a whole amount, 0 or more.`);
  if (p.cap_minor !== null && !isWhole(p.cap_minor))
    errors.push(`${path}.cap_minor: a whole amount, or empty for no cap.`);
  if (isWhole(p.min_minor) && isWhole(p.cap_minor) && p.cap_minor < p.min_minor)
    errors.push(`${path}: the cap can't be below the minimum.`);
}

/**
 * Checks one band list: increasing tops and (when `openEnded`) a last band
 * with no top, so every amount is priced. `fields` must be whole numbers.
 */
function checkBands(
  path: string,
  bands: unknown,
  openEnded: boolean,
  errors: string[],
  fields: { name: string; rate?: boolean }[],
  topKey = 'up_to_kobo',
): void {
  if (!Array.isArray(bands) || bands.length === 0) {
    errors.push(`${path}: at least one band is needed.`);
    return;
  }
  if (bands.length > MAX_BANDS) {
    errors.push(`${path}: at most ${MAX_BANDS} bands.`);
  }
  let previousTop = 0;
  bands.forEach((raw: unknown, i) => {
    const band = (raw ?? {}) as Record<string, unknown>;
    const where = `${path}[${i}]`;
    const top = band[topKey];
    const isLast = i === bands.length - 1;
    if (top === null) {
      if (!isLast)
        errors.push(`${where}: only the last band can be open-ended.`);
    } else if (!isWhole(top) || top <= previousTop) {
      errors.push(
        `${where}: "up to" must be a whole amount above the band before (${previousTop}).`,
      );
    } else {
      previousTop = top;
    }
    for (const f of fields) {
      const ok = f.rate ? isRate(band[f.name]) : isWhole(band[f.name]);
      if (!ok)
        errors.push(
          f.rate
            ? `${where}.${f.name}: whole basis points from 0 to 10000.`
            : `${where}.${f.name}: a whole amount, 0 or more.`,
        );
    }
  });
  const last = bands[bands.length - 1] as Record<string, unknown> | undefined;
  if (openEnded && last?.[topKey] !== null) {
    errors.push(
      `${path}: the last band must have no top, so every amount is priced.`,
    );
  }
}

function checkAssistantTiers(path: string, raw: unknown, errors: string[]) {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(`${path}: at least one tier is needed.`);
    return;
  }
  const isNum = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n >= 0;
  let previousMax = -1;
  raw.forEach((r: unknown, i) => {
    const t = (r ?? {}) as Partial<AssistantFeeTier>;
    const where = `${path}[${i}]`;
    if (!isNum(t.min) || t.min <= previousMax)
      errors.push(`${where}.min: a number above the tier before.`);
    if (t.max === null) {
      if (i !== raw.length - 1)
        errors.push(`${where}: only the last tier can be open-ended.`);
    } else if (!isNum(t.max) || (isNum(t.min) && t.max < t.min)) {
      errors.push(`${where}.max: a number not below its minimum, or empty.`);
    } else {
      previousMax = t.max;
    }
    if (t.type !== 'flat' && t.type !== 'percent')
      errors.push(`${where}.type: "flat" or "percent".`);
    if (!isNum(t.fee) || (t.type === 'percent' && t.fee > 100))
      errors.push(`${where}.fee: dollars, or a percent from 0 to 100.`);
  });
  if ((raw[raw.length - 1] as AssistantFeeTier | undefined)?.max !== null)
    errors.push(`${path}: the last tier must have no top.`);
}

/** Every problem with a schedule, in words an admin can act on; empty = valid. */
export function validateSchedule(input: unknown): string[] {
  const errors: string[] = [];
  const s = (input ?? {}) as Partial<PricingSchedule>;
  const obj = (v: unknown, path: string): Record<string, unknown> => {
    if (!v || typeof v !== 'object') {
      errors.push(`${path}: missing.`);
      return {};
    }
    return v as Record<string, unknown>;
  };
  const rate = (v: unknown, path: string) => {
    if (!isRate(v)) errors.push(`${path}: whole basis points from 0 to 10000.`);
  };

  const inflow = obj(s.inflow, 'inflow');
  checkProductFee('inflow.bridgepay', inflow.bridgepay, errors);
  checkBands(
    'inflow.bank_partner_notice',
    inflow.bank_partner_notice,
    true,
    errors,
    [{ name: 'fee_kobo' }, { name: 'rate_bps', rate: true }],
  );
  checkProductFee('card_funding', s.card_funding, errors);
  const links = obj(s.payment_links, 'payment_links');
  for (const k of ['ngn_transfer', 'ngn_card', 'usd'])
    checkProductFee(`payment_links.${k}`, links[k], errors);
  checkProductFee('tap_n_pay', s.tap_n_pay, errors);

  const gift = obj(s.gift, 'gift');
  checkStatus('gift', gift.status, errors);
  rate(gift.rate_bps, 'gift.rate_bps');
  if (!isWhole(gift.cap_kobo))
    errors.push('gift.cap_kobo: a whole number of kobo, 0 or more.');

  const interbank = obj(s.interbank_bridgepay_fee, 'interbank_bridgepay_fee');
  for (const t of ['tier_1', 'tier_2', 'tier_3'])
    checkBands(
      `interbank_bridgepay_fee.${t}`,
      interbank[t],
      t === 'tier_3',
      errors,
      [{ name: 'fee_kobo' }],
    );
  checkBands('bank_charge_estimate', s.bank_charge_estimate, true, errors, [
    { name: 'fee_kobo' },
    { name: 'vat_kobo' },
  ]);
  const stamp = obj(s.stamp_duty, 'stamp_duty');
  if (!isWhole(stamp.from_kobo) || !isWhole(stamp.fee_kobo))
    errors.push('stamp_duty: whole numbers of kobo, 0 or more.');

  const book = obj(s.book_transfer, 'book_transfer');
  if (!isWhole(book.free_up_to_kobo))
    errors.push(
      'book_transfer.free_up_to_kobo: a whole number of kobo, 0 or more.',
    );
  if (!isWhole(book.fee_kobo))
    errors.push('book_transfer.fee_kobo: a whole number of kobo, 0 or more.');

  const pa = obj(s.payment_assistant, 'payment_assistant');
  checkStatus('payment_assistant', pa.status, errors);
  checkAssistantTiers('payment_assistant.tiers', pa.tiers, errors);
  rate(pa.vat_bps, 'payment_assistant.vat_bps');
  rate(pa.assistant_commission_bps, 'payment_assistant.assistant_commission_bps');

  const bills = obj(s.bills, 'bills');
  checkStatus('bills', bills.status, errors);
  if (typeof bills.cashback_enabled !== 'boolean')
    errors.push('bills.cashback_enabled: true or false.');
  rate(bills.default_customer_share_bps, 'bills.default_customer_share_bps');
  const cats = obj(bills.categories, 'bills.categories');
  for (const c of BILL_CATEGORIES) {
    const cat = obj(cats[c], `bills.categories.${c}`);
    rate(cat.expected_commission_bps, `bills.categories.${c}.expected_commission_bps`);
    rate(cat.customer_share_bps, `bills.categories.${c}.customer_share_bps`);
  }
  const overrides = obj(bills.provider_overrides ?? {}, 'bills.provider_overrides');
  for (const [k, v] of Object.entries(overrides))
    rate(v, `bills.provider_overrides.${k}`);

  const cards = obj(s.cards, 'cards');
  for (const c of CARD_PRODUCTS) checkProductFee(`cards.${c}`, cards[c], errors);

  const intl = obj(s.international, 'international');
  for (const c of INTERNATIONAL_CORRIDORS)
    checkProductFee(`international.${c}`, intl[c], errors);
  const viaBanks = obj(intl.usd_via_banks, 'international.usd_via_banks');
  checkStatus('international.usd_via_banks', viaBanks.status, errors);
  checkBands(
    'international.usd_via_banks.margin_bands',
    viaBanks.margin_bands,
    true,
    errors,
    [{ name: 'rate_bps', rate: true }],
    'up_to_cents',
  );
  rate(viaBanks.vat_bps, 'international.usd_via_banks.vat_bps');

  const referral = obj(s.referral, 'referral');
  rate(referral.first_rate_bps, 'referral.first_rate_bps');
  rate(referral.second_rate_bps, 'referral.second_rate_bps');
  if (
    !isWhole(referral.first_months) ||
    !isWhole(referral.ends_after_months) ||
    referral.ends_after_months < referral.first_months
  )
    errors.push(
      'referral: whole months, and the end not before the first period ends.',
    );

  const limits = (s.transfer_limits ?? null) as Record<string, unknown> | null;
  if (!limits || typeof limits !== 'object') {
    errors.push('transfer_limits: the limits of every tier are needed.');
  } else {
    for (const key of LIMIT_TIERS) {
      const where = `transfer_limits.${key}`;
      const raw: unknown = limits[key];
      if (!raw || typeof raw !== 'object') {
        errors.push(`${where}: missing.`);
        continue;
      }
      const t: Partial<TierLimits> = raw;
      // 0 is not "no limit" here: every tier has a real cap.
      if (!isWhole(t.single_kobo) || t.single_kobo < 1)
        errors.push(`${where}.single_kobo: a whole number of kobo, at least 1.`);
      if (!isWhole(t.daily_kobo) || t.daily_kobo < 1)
        errors.push(`${where}.daily_kobo: a whole number of kobo, at least 1.`);
      if (
        isWhole(t.single_kobo) &&
        isWhole(t.daily_kobo) &&
        t.single_kobo > t.daily_kobo
      ) {
        errors.push(
          `${where}: one transfer can't be more than the daily limit.`,
        );
      }
      if (
        t.max_balance_kobo !== null &&
        (!isWhole(t.max_balance_kobo) || t.max_balance_kobo < 1)
      ) {
        errors.push(
          `${where}.max_balance_kobo: a whole number of kobo, or empty for no limit.`,
        );
      }
    }
  }
  return errors;
}

const productFee = (p: ProductFee): ProductFee => ({
  status: p.status,
  currency: p.currency,
  flat_minor: p.flat_minor,
  rate_bps: p.rate_bps,
  min_minor: p.min_minor,
  cap_minor: p.cap_minor ?? null,
});

/** Only the known fields, so nothing else is ever stored or served. */
export function normaliseSchedule(s: PricingSchedule): PricingSchedule {
  const bands = (list: FeeBand[]) =>
    list.map((b) => ({ up_to_kobo: b.up_to_kobo, fee_kobo: b.fee_kobo }));
  const map = <K extends string>(
    keys: readonly K[],
    f: (k: K) => ProductFee,
  ) => Object.fromEntries(keys.map((k) => [k, f(k)])) as Record<K, ProductFee>;
  return {
    inflow: {
      bridgepay: productFee(s.inflow.bridgepay),
      bank_partner_notice: s.inflow.bank_partner_notice.map((b) => ({
        up_to_kobo: b.up_to_kobo,
        fee_kobo: b.fee_kobo,
        rate_bps: b.rate_bps,
      })),
    },
    card_funding: productFee(s.card_funding),
    payment_links: {
      ngn_transfer: productFee(s.payment_links.ngn_transfer),
      ngn_card: productFee(s.payment_links.ngn_card),
      usd: productFee(s.payment_links.usd),
    },
    tap_n_pay: productFee(s.tap_n_pay),
    gift: {
      status: s.gift.status,
      rate_bps: s.gift.rate_bps,
      cap_kobo: s.gift.cap_kobo,
    },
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
    stamp_duty: {
      from_kobo: s.stamp_duty.from_kobo,
      fee_kobo: s.stamp_duty.fee_kobo,
    },
    book_transfer: {
      free_up_to_kobo: s.book_transfer.free_up_to_kobo,
      fee_kobo: s.book_transfer.fee_kobo,
    },
    payment_assistant: {
      status: s.payment_assistant.status,
      tiers: s.payment_assistant.tiers.map((t) => ({
        min: t.min,
        max: t.max,
        type: t.type,
        fee: t.fee,
      })),
      vat_bps: s.payment_assistant.vat_bps,
      assistant_commission_bps: s.payment_assistant.assistant_commission_bps,
    },
    bills: {
      status: s.bills.status,
      cashback_enabled: s.bills.cashback_enabled,
      default_customer_share_bps: s.bills.default_customer_share_bps,
      categories: Object.fromEntries(
        BILL_CATEGORIES.map((c) => [
          c,
          {
            expected_commission_bps:
              s.bills.categories[c].expected_commission_bps,
            customer_share_bps: s.bills.categories[c].customer_share_bps,
          },
        ]),
      ) as Record<BillCategoryKey, BillCategory>,
      provider_overrides: Object.fromEntries(
        Object.entries(s.bills.provider_overrides ?? {}).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
    },
    cards: map(CARD_PRODUCTS, (k) => productFee(s.cards[k])),
    international: {
      ...map(INTERNATIONAL_CORRIDORS, (k) => productFee(s.international[k])),
      usd_via_banks: {
        status: s.international.usd_via_banks.status,
        margin_bands: s.international.usd_via_banks.margin_bands.map((b) => ({
          up_to_cents: b.up_to_cents,
          rate_bps: b.rate_bps,
        })),
        vat_bps: s.international.usd_via_banks.vat_bps,
      },
    },
    referral: {
      first_rate_bps: s.referral.first_rate_bps,
      first_months: s.referral.first_months,
      second_rate_bps: s.referral.second_rate_bps,
      ends_after_months: s.referral.ends_after_months,
    },
    transfer_limits: Object.fromEntries(
      LIMIT_TIERS.map((key) => {
        const t = s.transfer_limits[key];
        return [
          key,
          {
            single_kobo: t.single_kobo,
            daily_kobo: t.daily_kobo,
            max_balance_kobo: t.max_balance_kobo ?? null,
          },
        ];
      }),
    ) as Record<LimitTier, TierLimits>,
  };
}

// ─── Working out fees ─────────────────────────────────────────────────────────

/** A product's fee on an amount (kobo or cents, as the product's currency). */
export function productFeeMinor(p: ProductFee, amountMinor: number): number {
  if (amountMinor <= 0) return 0;
  const raw = p.flat_minor + Math.round((amountMinor * p.rate_bps) / 10_000);
  const atLeast = Math.max(p.min_minor, raw);
  return p.cap_minor === null ? atLeast : Math.min(p.cap_minor, atLeast);
}

/** The bank partner's estimated take on money received (for the notice only). */
export function inflowPartnerFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule,
): number {
  if (amountKobo <= 0) return 0;
  const bands = schedule.inflow.bank_partner_notice;
  const band =
    bands.find((b) => b.up_to_kobo === null || amountKobo <= b.up_to_kobo) ??
    bands[bands.length - 1];
  return band.fee_kobo + Math.round((amountKobo * band.rate_bps) / 10_000);
}

/** The Payment Assistant service fee on a request, in dollars (to the cent). */
export function assistantServiceFeeUsd(
  amountUsd: number,
  schedule: PricingSchedule,
): number {
  const tiers = schedule.payment_assistant.tiers;
  const tier =
    tiers.find(
      (t) => amountUsd >= t.min && (t.max === null || amountUsd <= t.max),
    ) ?? (amountUsd < tiers[0].min ? tiers[0] : tiers[tiers.length - 1]);
  const fee = tier.type === 'flat' ? tier.fee : (amountUsd * tier.fee) / 100;
  return Math.round(fee * 100) / 100;
}
