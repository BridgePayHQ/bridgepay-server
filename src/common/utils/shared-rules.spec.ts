import {
  ACCOUNT_NUMBER_PATTERN,
  BIOMETRIC_SECRET_PATTERN,
  BUSINESS_PASSWORD_PATTERN,
  IDENTITY_NUMBER_PATTERN,
  ISO_DATE_PATTERN,
  MONTH_PATTERN,
  REGISTRATION_NUMBER_PATTERN,
} from '../constants/patterns';
import { DAY_MS, LAGOS_OFFSET_MS, REVIEW_AFTER_MS } from '../constants/time';
import { splitPhone, toE164 } from './phone.util';
import { signRegistrationSession } from './registration-session.util';
import { escapeRegExp } from './text.util';

describe('toE164', () => {
  it.each([
    ['08012345678', '+2348012345678'],
    ['8012345678', '+2348012345678'],
    ['2348012345678', '+2348012345678'],
    ['+2348012345678', '+2348012345678'],
    ['+447911123456', '+447911123456'],
    ['', ''],
  ])('%s becomes %s', (given, expected) => {
    expect(toE164(given)).toBe(expected);
  });
});

describe('splitPhone', () => {
  it('splits an international number into its code and the rest', () => {
    expect(splitPhone('+2348012345678')).toEqual({
      phone_country_code: '+234',
      phone_number: '8012345678',
    });
  });

  it('takes a number without a + to be Nigerian and keeps it as given', () => {
    expect(splitPhone('08012345678')).toEqual({
      phone_country_code: '+234',
      phone_number: '08012345678',
    });
  });

  it('gives an empty number for nothing', () => {
    expect(splitPhone('')).toEqual({
      phone_country_code: '+234',
      phone_number: '',
    });
  });
});

describe('escapeRegExp', () => {
  it('makes every special character match literally', () => {
    const text = 'a.b*c+d?e^f$g{h}i(j)k|l[m]n\\o';
    expect(new RegExp(`^${escapeRegExp(text)}$`).test(text)).toBe(true);
    expect(new RegExp(`^${escapeRegExp('a.c')}$`).test('abc')).toBe(false);
  });
});

describe('signRegistrationSession', () => {
  it('signs a one-hour token good only for registration', () => {
    const sign = jest.fn().mockReturnValue('token');
    const get = jest.fn().mockReturnValue('secret');

    const token = signRegistrationSession(
      { sign },
      { get },
      'session-1',
      'ada@example.com',
    );

    expect(token).toBe('token');
    expect(get).toHaveBeenCalledWith('REGISTRATION_JWT_SECRET');
    expect(sign).toHaveBeenCalledWith(
      { sub: 'session-1', email: 'ada@example.com', purpose: 'registration' },
      { secret: 'secret', expiresIn: '1h' },
    );
  });
});

describe('time limits', () => {
  it('keeps the figures every service relied on', () => {
    expect(DAY_MS).toBe(86_400_000);
    expect(LAGOS_OFFSET_MS).toBe(3_600_000);
    expect(REVIEW_AFTER_MS).toBe(86_400_000);
  });
});

describe('patterns', () => {
  it.each([
    [ACCOUNT_NUMBER_PATTERN, '0117305401', '011730540'],
    [IDENTITY_NUMBER_PATTERN, '12345678901', '1234567890a'],
    [MONTH_PATTERN, '2026-12', '2026-13'],
    [ISO_DATE_PATTERN, '2026-12-03', '03-12-2026'],
    [REGISTRATION_NUMBER_PATTERN, 'rc123456', 'RC1234'],
    [BUSINESS_PASSWORD_PATTERN, 'abcdefg1', 'abcdefgh'],
    [BIOMETRIC_SECRET_PATTERN, 'a'.repeat(64), 'A'.repeat(64)],
  ])('%s accepts %s and refuses %s', (pattern, good, bad) => {
    expect(pattern.test(good)).toBe(true);
    expect(pattern.test(bad)).toBe(false);
  });

  it('can be reused: none carries state between checks', () => {
    for (const pattern of [ACCOUNT_NUMBER_PATTERN, MONTH_PATTERN]) {
      expect(pattern.global).toBe(false);
      expect(pattern.sticky).toBe(false);
    }
  });
});
