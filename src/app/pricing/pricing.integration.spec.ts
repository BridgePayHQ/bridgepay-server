import { Test, type TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import type { Model } from 'mongoose';
import { PricingService } from './pricing.service';
import {
  DEFAULT_SCHEDULE,
  HARD_LIMITS,
  validateSchedule,
  type PricingSchedule,
} from './pricing-schedule';
import {
  PricingVersion,
  PricingVersionSchema,
  PricingVersionStatus,
  type PricingVersionDocument,
} from './schemas/pricing-version.schema';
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
      priceTransfer(1_000_000, { internal: false, tier: TransferPricingTier.TIER_1 }, before.schedule)
        .bridgepay_fee_kobo,
    ).toBe(500);

    await pricing.approve(APPROVER, proposed.id);
    const after = pricing.current();
    expect(after.version).toBe(2);
    expect(
      priceTransfer(1_000_000, { internal: false, tier: TransferPricingTier.TIER_1 }, after.schedule)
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
    bad.interbank_bridgepay_fee.tier_1[0].fee_kobo = 500_000; // ₦5,000 typed for ₦5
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
    s.interbank_bridgepay_fee.tier_3[4].up_to_kobo = 30_000_000_00;
    s.bank_charge_estimate[1].up_to_kobo = 10;
    const errors = validateSchedule(s).join(' ');
    expect(errors).toMatch(/tier_3: the last band must have no top/);
    expect(errors).toMatch(/bank_charge_estimate\[1\]: "up to" must be/);
  });

  it('holds every fee under its hard ceiling', () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.gift.rate_bps = HARD_LIMITS.gift_rate_bps + 1;
    s.book_transfer.fee_kobo = HARD_LIMITS.book_fee_kobo + 1;
    s.bank_charge_estimate[0].vat_kobo = 500; // more than 7.5% of ₦10
    const errors = validateSchedule(s).join(' ');
    expect(errors).toMatch(/gift.rate_bps/);
    expect(errors).toMatch(/book_transfer.fee_kobo/);
    expect(errors).toMatch(/bank_charge_estimate\[0\]: VAT/);
  });

  it('holds transfer limits under the platform ceiling, and sane', () => {
    const s = structuredClone(DEFAULT_SCHEDULE);
    s.transfer_limits.tier_3.single_kobo = HARD_LIMITS.personal_single_kobo + 1;
    s.transfer_limits.tier_3.daily_kobo = HARD_LIMITS.personal_daily_kobo + 1;
    s.transfer_limits.tier_1.single_kobo = s.transfer_limits.tier_1.daily_kobo + 1;
    s.transfer_limits.tier_0.daily_kobo = 0; // 0 is never "no limit"
    s.transfer_limits.business_3.single_kobo = HARD_LIMITS.business_single_kobo + 1;
    const errors = validateSchedule(s).join(' ');
    expect(errors).toMatch(/transfer_limits.tier_3.single_kobo/);
    expect(errors).toMatch(/transfer_limits.tier_3.daily_kobo/);
    expect(errors).toMatch(/transfer_limits.tier_1: one transfer can't be more/);
    expect(errors).toMatch(/transfer_limits.tier_0.daily_kobo/);
    expect(errors).toMatch(/transfer_limits.business_3.single_kobo/);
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
    expect(giftFeeKobo(100_000_000)).toBe(20_000); // capped at ₦200
  });
});
