import { inflowFeeNaira } from './inflow-fee.util';

describe('inflowFeeNaira', () => {
  it.each([
    [0, 0],
    [1, 5],
    [1_000, 5],
    [1_001, 5.01],
    [5_000, 25],
    [9_999, 50],
    [10_000, 50],
    [2_500_000, 50],
  ])('₦%d costs ₦%d', (amount, fee) => {
    expect(inflowFeeNaira(amount)).toBe(fee);
  });
});
