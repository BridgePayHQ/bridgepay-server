import { Test, type TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import { PricingService } from './pricing.service';
import {
  DEFAULT_SCHEDULE,
  LEGACY_SECTIONS,
  validateSchedule,
  type PricingSchedule,
} from './pricing-schedule';
import {
  PricingVersion,
  PricingVersionSchema,
  PricingVersionStatus,
  type PricingVersionDocument,
} from './schemas/pricing-version.schema';
import { Setting, SettingSchema } from '../master/settings/schemas/setting.schema';
import { giftFeeKobo, priceTransfer, TransferPricingTier } from '../merchants/transfer-pricing';

const PROPOSER = { id: 'admin-1', email: 'ada@bridgepay.com.ng' };
const APPROVER = { id: 'super-1', email: 'tolu@bridgepay.com.ng' };

/** The defaults with the Tier 1 BridgePay fee (₦5 band) raised to ₦7. */
const raisedTier1 = (): PricingSchedule => {
  const s = structuredClone(DEFAULT_SCHEDULE);
  s.interbank_bridgepay_fee.tier_1[0].fee_kobo = 700;
  return s;
};

describe('PricingService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let pricing: PricingService;
  let versions: Model<PricingVersionDocument>;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_pricing_test')),
        MongooseModule.forFeature([
          { name: PricingVersion.name, schema: PricingVersionSchema },
          { name: Setting.name, schema: SettingSchema },
        ]),
      ],
      providers: [PricingService],
    }).compile();
    await moduleRef.init();
    pricing = moduleRef.get(PricingService);
    versions = moduleRef.get(getModelToken(PricingVersion.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    await versions.deleteMany({});
    await pricing.onModuleInit();
  });
  afterEach(() => pricing.onModuleDestroy());

  it('seeds version 1 from the pricing sheet, once', async () => {
    await pricing.onModuleInit(); // a second server starting
    const all = await versions.find({}).lean();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ version: 1, status: PricingVersionStatus.APPROVED });
    expect(pricing.current()).toEqual({ version: 1, schedule: DEFAULT_SCHEDULE });
  });

  it('never overwrites what admins approved when the server restarts', async () => {
    const proposed = await pricing.propose(PROPOSER, {
      schedule: raisedTier1(),
      note: 'Test',
    });
    await pricing.approve(APPROVER, proposed.id);
    await pricing.onModuleInit();
    expect(pricing.current().version).toBe(2);
    expect(
      pricing.current().schedule.interbank_bridgepay_fee.tier_1[0].fee_kobo,
    ).toBe(700);
  });

  it('needs a second person: the proposer cannot approve their own change', async () => {
    const proposed = await pricing.propose(PROPOSER, {
      schedule: raisedTier1(),
      note: 'Test',
    });
    await expect(pricing.approve(PROPOSER, proposed.id)).rejects.toThrow(
      /second person/,
    );
    // Nothing changed for customers.
    expect(pricing.current().version).toBe(1);
  });

  it('charges the new price only once approved, and records the version', async () => {
    const proposed = await pricing.propose(PROPOSER, {
      schedule: raisedTier1(),
      note: 'Raise the Tier 1 fee',
    });
    const before = pricing.current();
    expect(
      priceTransfer(500_000, { internal: false, tier: TransferPricingTier.TIER_1 }, before.schedule)
        .bridgepay_fee_kobo,
    ).toBe(500);

    await pricing.approve(APPROVER, proposed.id);
    const after = pricing.current();
    expect(after.version).toBe(2);
    expect(
      priceTransfer(500_000, { internal: false, tier: TransferPricingTier.TIER_1 }, after.schedule)
        .bridgepay_fee_kobo,
    ).toBe(700);
  });

  it('applies a scheduled change exactly from its start time', async () => {
    const start = new Date(Date.now() + 60 * 60 * 1_000);
    const proposed = await pricing.propose(PROPOSER, {
      schedule: raisedTier1(),
      effective_from: start.toISOString(),
      note: 'From the top of the hour',
    });
    await pricing.approve(APPROVER, proposed.id);

    expect(pricing.current().version).toBe(1);
    expect(pricing.current(start.getTime() - 1).version).toBe(1);
    expect(pricing.current(start.getTime()).version).toBe(2);
    expect((await pricing.overview()).scheduled).toHaveLength(1);
  });

  it('lets a Super Admin withdraw an approved change before it starts', async () => {
    const start = new Date(Date.now() + 60 * 60 * 1_000);
    const proposed = await pricing.propose(PROPOSER, {
      schedule: raisedTier1(),
      effective_from: start.toISOString(),
      note: 'Later',
    });
    await pricing.approve(APPROVER, proposed.id);
    await expect(
      pricing.cancel({ ...PROPOSER, isSuperAdmin: false }, proposed.id),
    ).rejects.toThrow(/Super Admin/);
    await pricing.cancel({ ...APPROVER, isSuperAdmin: true }, proposed.id);
    expect(pricing.current(start.getTime() + 1).version).toBe(1);
  });

  it('keeps one change in review at a time', async () => {
    await pricing.propose(PROPOSER, { schedule: raisedTier1(), note: 'One' });
    await expect(
      pricing.propose(PROPOSER, { schedule: raisedTier1(), note: 'Two' }),
    ).rejects.toThrow(/already waiting/);
  });

  it('refuses a schedule that is not valid, saying what is wrong', async () => {
    const bad = raisedTier1();
    bad.interbank_bridgepay_fee.tier_1[0].fee_kobo = -500; // a minus sign typed in
    await expect(
      pricing.propose(PROPOSER, { schedule: bad, note: 'Typo' }),
    ).rejects.toThrow(/not valid/);
    expect(await versions.countDocuments({ status: PricingVersionStatus.PENDING })).toBe(0);
  });

  it('ignores a version that was edited by hand into something invalid', async () => {
    await versions.create({
      version: 9,
      status: PricingVersionStatus.APPROVED,
      schedule: { ...DEFAULT_SCHEDULE, gift: { rate_bps: -1, cap_kobo: 0 } },
      effective_from: new Date(),
      proposed_by: PROPOSER,
    });
    await pricing.refresh();
    // Still version 1, never a zero or broken price.
    expect(pricing.current().version).toBe(1);
  });

  it('gives a version from before limits existed the code limits', async () => {
    const oldShape: Partial<PricingSchedule> = structuredClone(DEFAULT_SCHEDULE);
    delete oldShape.transfer_limits;
    await versions.create({
      version: 2,
      status: PricingVersionStatus.APPROVED,
      schedule: oldShape,
      effective_from: new Date(Date.now() - 1_000),
      proposed_by: PROPOSER,
    });
    await pricing.refresh();
    expect(pricing.current().version).toBe(2);
    expect(pricing.current().schedule.transfer_limits).toEqual(
      DEFAULT_SCHEDULE.transfer_limits,
    );
  });

  it('prices an older version\'s missing sections as they were, and proposes the sheet once', async () => {
    await versions.deleteMany({});
    // A database priced before 15 Dec 2026: only the old sections.
    const old = {
      interbank_bridgepay_fee: DEFAULT_SCHEDULE.interbank_bridgepay_fee,
      bank_charge_estimate: DEFAULT_SCHEDULE.bank_charge_estimate,
      book_transfer: { free_up_to_kobo: 1_000_00, fee_kobo: 5_00 },
      gift: { rate_bps: 100, cap_kobo: 200_00 },
    };
    await versions.create({
      version: 1,
      status: PricingVersionStatus.APPROVED,
      schedule: old,
      effective_from: new Date(0),
      proposed_by: { id: 'system', email: null },
    });
    await pricing.onModuleInit();
    const live = pricing.current().schedule;
    expect(pricing.current().version).toBe(1);
    expect(live.payment_links.ngn_transfer).toEqual(LEGACY_SECTIONS.payment_links.ngn_transfer);
    expect(live.referral).toEqual(LEGACY_SECTIONS.referral);
    expect(live.gift).toEqual({ status: 'active', rate_bps: 100, cap_kobo: 200_00 });

    const pending = await versions.find({ status: PricingVersionStatus.PENDING }).lean();
    expect(pending).toHaveLength(1);
    expect(pending[0].proposed_by).toMatchObject({ id: 'system' });
    expect(pending[0].schedule).toEqual(DEFAULT_SCHEDULE);

    // Rejected, it is not proposed again on the next start.
    await pricing.reject(APPROVER, String(pending[0]._id), 'Not yet');
    await pricing.onModuleInit();
    expect(await versions.countDocuments({ status: PricingVersionStatus.PENDING })).toBe(0);
  });

  it('changes a limit only once a second admin approves it', async () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.transfer_limits.tier_2.daily_kobo = 2_000_000_00; // ₦2M
    const proposed = await pricing.propose(PROPOSER, { schedule: s, note: 'Lower Tier 2 daily' });
    expect(pricing.current().schedule.transfer_limits.tier_2.daily_kobo).toBe(3_000_000_00);
    await expect(pricing.approve(PROPOSER, proposed.id)).rejects.toThrow(/second person/);
    await pricing.approve(APPROVER, proposed.id);
    expect(pricing.current().schedule.transfer_limits.tier_2.daily_kobo).toBe(2_000_000_00);
  });

  it('keeps the limits in force when a fee change leaves them out', async () => {
    const feesOnly: Partial<PricingSchedule> = raisedTier1();
    delete feesOnly.transfer_limits;
    const proposed = await pricing.propose(PROPOSER, { schedule: feesOnly, note: 'Fees only' });
    expect(proposed.schedule.transfer_limits).toEqual(DEFAULT_SCHEDULE.transfer_limits);
  });
});

describe('validateSchedule', () => {
  it('accepts the pricing sheet', () => {
    expect(validateSchedule(DEFAULT_SCHEDULE)).toEqual([]);
  });

  it('needs every amount priced and bands in order', () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.interbank_bridgepay_fee.tier_3[6].up_to_kobo = 30_000_000_00;
    s.bank_charge_estimate[1].up_to_kobo = 10;
    const errors = validateSchedule(s).join(' ');
    expect(errors).toMatch(/tier_3: the last band must have no top/);
    expect(errors).toMatch(/bank_charge_estimate\[1\]: "up to" must be/);
  });

  it('has no ceilings: any price a Super Admin approves goes', () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.gift.rate_bps = 500;
    s.gift.cap_kobo = 10_000_00;
    s.book_transfer.fee_kobo = 100_00;
    s.interbank_bridgepay_fee.tier_3[6].fee_kobo = 500_00;
    s.transfer_limits.tier_3.single_kobo = 50_000_000_00;
    s.transfer_limits.tier_3.daily_kobo = 100_000_000_00;
    expect(validateSchedule(s)).toEqual([]);
  });

  it('refuses only what cannot be worked out', () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.gift.rate_bps = 10_001; // over 100%
    s.book_transfer.fee_kobo = -1;
    s.payment_links.ngn_transfer.cap_minor = 5;
    s.payment_links.ngn_transfer.min_minor = 10;
    s.payment_assistant.tiers[4].max = 2_000;
    s.bills.categories.cable.customer_share_bps = 12_000;
    s.referral.ends_after_months = 6;
    s.transfer_limits.tier_1.single_kobo = s.transfer_limits.tier_1.daily_kobo + 1;
    s.transfer_limits.tier_0.daily_kobo = 0; // 0 is never "no limit"
    const errors = validateSchedule(s).join(' ');
    expect(errors).toMatch(/gift.rate_bps/);
    expect(errors).toMatch(/book_transfer.fee_kobo/);
    expect(errors).toMatch(/payment_links.ngn_transfer: the cap can't be below/);
    expect(errors).toMatch(/payment_assistant.tiers: the last tier must have no top/);
    expect(errors).toMatch(/bills.categories.cable.customer_share_bps/);
    expect(errors).toMatch(/referral: whole months/);
    expect(errors).toMatch(/transfer_limits.tier_1: one transfer can't be more/);
    expect(errors).toMatch(/transfer_limits.tier_0.daily_kobo/);
  });

  it('matches the PRD limits for personal tiers', () => {
    const l = DEFAULT_SCHEDULE.transfer_limits;
    expect([l.tier_0.single_kobo, l.tier_0.daily_kobo, l.tier_0.max_balance_kobo]).toEqual([10_000_00, 20_000_00, 100_000_00]);
    expect([l.tier_1.single_kobo, l.tier_1.daily_kobo, l.tier_1.max_balance_kobo]).toEqual([50_000_00, 200_000_00, 300_000_00]);
    expect([l.tier_2.single_kobo, l.tier_2.daily_kobo, l.tier_2.max_balance_kobo]).toEqual([500_000_00, 3_000_000_00, 5_000_000_00]);
    expect([l.tier_3.single_kobo, l.tier_3.daily_kobo, l.tier_3.max_balance_kobo]).toEqual([2_500_000_00, 10_000_000_00, null]);
  });

  it('works the gift fee from basis points', () => {
    expect(giftFeeKobo(500_000)).toBe(5_000); // 1% of ₦5,000
    expect(giftFeeKobo(100_000_000)).toBe(50_000); // capped at ₦500
  });
});
