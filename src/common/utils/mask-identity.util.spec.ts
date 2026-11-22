import { maskIdentityNumber, withMaskedIdentity } from './mask-identity.util';

describe('maskIdentityNumber', () => {
  it('keeps three digits at each end of a BVN', () => {
    expect(maskIdentityNumber('22312345901')).toBe('223*****901');
  });

  it('hides very short values completely', () => {
    expect(maskIdentityNumber('12345')).toBe('*****');
  });

  it('returns null when there is no number', () => {
    expect(maskIdentityNumber(undefined)).toBeNull();
    expect(maskIdentityNumber('')).toBeNull();
  });

  it('masks a stored record without changing the original', () => {
    const user = { email: 'a@b.c', identity_number: '22312345901' };
    expect(withMaskedIdentity(user)).toEqual({ email: 'a@b.c', identity_number: '223*****901' });
    expect(user.identity_number).toBe('22312345901');
  });

  it('uses toObject on database documents', () => {
    const doc = { toObject: () => ({ identity_number: '12345678901', name: 'Ada' }) };
    expect(withMaskedIdentity(doc as never)).toEqual({ identity_number: '123*****901', name: 'Ada' });
  });
});
