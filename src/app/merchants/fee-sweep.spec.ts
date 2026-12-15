import {
  bridgepayShareOfFee,
  bridgepayShareOfGift,
  sweepableKobo,
} from './fee-sweep';

describe('sweepableKobo', () => {
  // The sandbox organisation on 1 Oct 2026: ₦509.50 at SafeHaven, ₦348.75
  // owed to its purposes, ₦150.75 of fees earned, and an unannounced ₦10
  // credit that is the organisation's, not BridgePay's.
  const SANDBOX = {
    accountBalanceKobo: 50_950,
    purposesKobo: 34_875,
    inFlightKobo: 0,
    earnedKobo: 15_075,
    sweptKobo: 0,
  };

  it('takes what BridgePay earned, and leaves money it was never told about', () => {
    expect(sweepableKobo(SANDBOX)).toBe(15_075);
  });

  it('takes only what is spare, holding back transfers still on their way out', () => {
    expect(sweepableKobo({ ...SANDBOX, inFlightKobo: 10_000 })).toBe(6_075);
  });

  it('subtracts earlier sweeps and never goes below nothing', () => {
    expect(sweepableKobo({ ...SANDBOX, sweptKobo: 15_000 })).toBe(75);
    expect(sweepableKobo({ ...SANDBOX, sweptKobo: 20_000 })).toBe(0);
    expect(sweepableKobo({ ...SANDBOX, accountBalanceKobo: 1_000 })).toBe(0);
  });
});

describe('bridgepayShareOfFee', () => {
  it("is only BridgePay's part of a priced transfer fee", () => {
    expect(
      bridgepayShareOfFee({
        fee_kobo: 1_575,
        fee_breakdown: { bridgepay_fee_kobo: 500 },
      }),
    ).toBe(500);
  });

  it('is the whole fee on payouts from before the pricing sheet', () => {
    expect(bridgepayShareOfFee({ fee_kobo: 1_500, fee_breakdown: null })).toBe(
      1_500,
    );
    expect(bridgepayShareOfFee({ fee_kobo: 2_500 })).toBe(2_500);
  });
});

describe('bridgepayShareOfGift', () => {
  it('is nothing of a bank’s own charge on money received', () => {
    expect(
      bridgepayShareOfGift({
        fee_kobo: 1_000,
        fee_breakdown: { charged_by_bank: true, bridgepay_fee_kobo: 0 },
      }),
    ).toBe(0);
  });

  it('is the whole fee on gifts booked before the inflow pricing', () => {
    expect(bridgepayShareOfGift({ fee_kobo: 1_575 })).toBe(1_575);
    expect(
      bridgepayShareOfGift({ fee_kobo: 1_575, fee_breakdown: null }),
    ).toBe(1_575);
  });
});
