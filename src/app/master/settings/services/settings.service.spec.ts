/**
 * Start-up sync of default settings: new keys are created, a placeholder
 * default still untouched is replaced, and anything an admin set is kept.
 */
import { DEFAULT_SCHEDULE } from '../../../pricing/pricing-schedule';
import { SettingsService } from './settings.service';
import { DEFAULT_BILL_COMMISSION_SPLIT } from '../../../bills/bill-commission';

type Args = ConstructorParameters<typeof SettingsService>;

describe('SettingsService.syncSettings', () => {
  const stored = new Map<string, { _id: string; key: string; value: unknown }>();
  const model = {
    findOne: jest.fn(({ key }: { key: string }) => Promise.resolve(stored.get(key) ?? null)),
    create: jest.fn((doc: { key: string; value: unknown }) => {
      stored.set(doc.key, { _id: doc.key, ...doc });
      return Promise.resolve(doc);
    }),
    updateOne: jest.fn(({ _id }: { _id: string }, { $set }: { $set: { value: unknown } }) => {
      stored.get(_id)!.value = $set.value;
      return Promise.resolve({});
    }),
  };
  const service = new SettingsService(
    model as unknown as Args[0],
    { current: () => ({ version: 1, schedule: DEFAULT_SCHEDULE }) } as unknown as Args[1],
  );

  beforeEach(() => {
    stored.clear();
    jest.clearAllMocks();
    // manual_rates exists, so start-up doesn't fetch market rates.
    stored.set('manual_rates', { _id: 'manual_rates', key: 'manual_rates', value: {} });
  });

  it('replaces the untouched placeholder with the pricing sheet', async () => {
    stored.set('bill_commission_split', {
      _id: 'bill_commission_split',
      key: 'bill_commission_split',
      // As MongoDB holds it: Mongoose dropped the empty `overrides`.
      value: { enabled: false, customer_share: 0.5 },
    });

    await service.syncSettings();

    expect(stored.get('bill_commission_split')!.value).toEqual(DEFAULT_BILL_COMMISSION_SPLIT);
  });

  it('keeps a split an admin set, even one that is off', async () => {
    const admins = { enabled: false, customer_share: 0.4, overrides: {} };
    stored.set('bill_commission_split', {
      _id: 'bill_commission_split',
      key: 'bill_commission_split',
      value: admins,
    });

    await service.syncSettings();

    expect(stored.get('bill_commission_split')!.value).toEqual(admins);
  });

  it('creates the split from the pricing sheet on a new database', async () => {
    await service.syncSettings();
    expect(stored.get('bill_commission_split')!.value).toEqual(DEFAULT_BILL_COMMISSION_SPLIT);
  });
});
