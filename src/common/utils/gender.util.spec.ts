import { genderFromIdentityResponse, parseGender } from './gender.util';

describe('parseGender', () => {
  it.each([
    ['m', 'MALE'],
    ['M', 'MALE'],
    ['Male', 'MALE'],
    [' f ', 'FEMALE'],
    ['FEMALE', 'FEMALE'],
  ])('%s → %s', (raw, expected) => {
    expect(parseGender(raw)).toBe(expected);
  });

  it('does not guess', () => {
    expect(parseGender('x')).toBeUndefined();
    expect(parseGender('')).toBeUndefined();
    expect(parseGender(null)).toBeUndefined();
  });

  it('reads the nested provider response', () => {
    expect(genderFromIdentityResponse({ providerResponse: { gender: 'f' } })).toBe('FEMALE');
    expect(genderFromIdentityResponse({ gender: 'Male' })).toBe('MALE');
  });
});
