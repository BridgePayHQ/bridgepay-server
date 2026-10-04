import mongoose from 'mongoose';
import { DonationSchema } from './donation.schema';
import { PurposeSchema } from './purpose.schema';
import { WithdrawalSchema } from './withdrawal.schema';
import { WHOLE_KOBO } from './whole-kobo';

/** Validation only: models on a connection that never opens. */
const conn = mongoose.createConnection();
const Purpose = conn.model('WholeKoboPurpose', PurposeSchema);
const Donation = conn.model('WholeKoboDonation', DonationSchema);
const Withdrawal = conn.model('WholeKoboWithdrawal', WithdrawalSchema);

const errorsOn = (doc: mongoose.Document) =>
  Object.keys(doc.validateSync()?.errors ?? {});

describe('money is stored as whole kobo', () => {
  it('accepts whole kobo, zero and an empty optional amount', () => {
    expect(WHOLE_KOBO.validator(24_875)).toBe(true);
    expect(WHOLE_KOBO.validator(0)).toBe(true);
    expect(WHOLE_KOBO.validator(null)).toBe(true);
    expect(WHOLE_KOBO.validator(undefined)).toBe(true);
  });

  it('refuses a fraction of a kobo on a pocket balance', () => {
    expect(errorsOn(new Purpose({ balance_kobo: 100.5 }))).toContain(
      'balance_kobo',
    );
    expect(errorsOn(new Purpose({ balance_kobo: 100 }))).not.toContain(
      'balance_kobo',
    );
  });

  it('refuses fractions on a payment and a payout', () => {
    const donation = new Donation({
      amount_kobo: 5_000.25,
      fee_kobo: 75,
      net_kobo: 4_925.25,
    });
    expect(errorsOn(donation)).toEqual(
      expect.arrayContaining(['amount_kobo', 'net_kobo']),
    );
    expect(errorsOn(donation)).not.toContain('fee_kobo');

    const payout = new Withdrawal({
      amount_kobo: 10_000,
      fee_kobo: 2.5,
      total_debit_kobo: 10_002.5,
    });
    expect(errorsOn(payout)).toEqual(
      expect.arrayContaining(['fee_kobo', 'total_debit_kobo']),
    );
    expect(errorsOn(payout)).not.toContain('amount_kobo');
  });
});
