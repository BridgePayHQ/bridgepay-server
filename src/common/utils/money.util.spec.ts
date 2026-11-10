import {
  feeToKobo,
  formatKobo,
  formatKoboCompact,
  koboToNaira,
  nairaToKobo,
} from './money.util';

describe('money.util', () => {
  describe('nairaToKobo', () => {
    it('converts whole and fractional naira to whole kobo', () => {
      expect(nairaToKobo(100)).toBe(10_000);
      expect(nairaToKobo(940.2)).toBe(94_020);
      // 10.75 * 100 = 1074.9999999999998 in IEEE-754
      expect(nairaToKobo(10.75)).toBe(1_075);
      expect(nairaToKobo(0.81)).toBe(81);
    });

    it('accepts numeric strings (SafeHaven occasionally returns them)', () => {
      expect(nairaToKobo('50')).toBe(5_000);
      expect(nairaToKobo('10.75')).toBe(1_075);
    });

    it('treats missing / non-numeric input as 0', () => {
      expect(nairaToKobo(undefined)).toBe(0);
      expect(nairaToKobo(null)).toBe(0);
      expect(nairaToKobo('abc')).toBe(0);
      expect(nairaToKobo(NaN)).toBe(0);
    });
  });

  describe('koboToNaira', () => {
    it('converts kobo to naira', () => {
      expect(koboToNaira(94_020)).toBe(940.2);
      expect(koboToNaira(0)).toBe(0);
      expect(koboToNaira(undefined)).toBe(0);
    });
  });

  describe('feeToKobo', () => {
    it('converts every fee component and defaults missing ones to 0', () => {
      expect(
        feeToKobo({ bridgepay_fee: 10, total_bridgepay: 10, safehaven_fee: 10.75, safehaven_vat: 0.81 }),
      ).toEqual({
        bridgepay_fee: 1_000,
        vat: 0,
        total_bridgepay: 1_000,
        safehaven_fee: 1_075,
        safehaven_vat: 81,
        safehaven_stamp_duty: 0,
      });
      expect(feeToKobo(undefined).total_bridgepay).toBe(0);
    });
  });

  describe('formatKobo / formatKoboCompact', () => {
    it('always shows two decimals', () => {
      expect(formatKobo(94_020)).toBe('940.20');
      expect(formatKobo(123_450)).toBe('1,234.50');
      expect(formatKobo(500_000)).toBe('5,000.00');
    });

    it('drops .00 only for whole naira in compact form', () => {
      expect(formatKoboCompact(500_000)).toBe('5,000');
      expect(formatKoboCompact(500_050)).toBe('5,000.50');
      expect(formatKoboCompact(500_005)).toBe('5,000.05');
    });
  });
});
