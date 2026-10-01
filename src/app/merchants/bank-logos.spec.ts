import {
  indexBankLogos,
  logoFor,
  normaliseBankName,
  type BankLogoEntry,
} from './bank-logos';

const DIRECTORY: BankLogoEntry[] = [
  {
    name: 'Access Bank',
    code: '044',
    logo: 'https://nigerianbanks.xyz/logo/access-bank.png',
  },
  {
    name: 'Zenith Bank',
    code: '000015',
    logo: 'https://nigerianbanks.xyz/logo/zenith-bank.png',
  },
  {
    name: 'Kuda Bank',
    code: '50211',
    logo: 'https://nigerianbanks.xyz/logo/kuda-bank.png',
  },
  {
    name: 'Guaranty Trust Bank',
    code: '058',
    logo: 'https://nigerianbanks.xyz/logo/guaranty-trust-bank.png',
  },
  {
    name: 'OPay Digital Services Limited (OPay)',
    code: '999992',
    logo: 'https://nigerianbanks.xyz/logo/paycom.png',
  },
  { name: 'Shady Bank', code: '999999', logo: 'http://insecure.example/x.png' },
];

describe('bank logos', () => {
  const index = indexBankLogos(DIRECTORY);

  it('normalises names so two lists agree on the same bank', () => {
    expect(normaliseBankName('ACCESS BANK PLC')).toBe('access');
    expect(normaliseBankName('Access Bank')).toBe('access');
    expect(normaliseBankName('KUDA MICROFINANCE BANK')).toBe('kuda');
    expect(normaliseBankName('First Bank of Nigeria')).toBe('first');
  });

  it('matches by NIP code first', () => {
    expect(logoFor({ code: '000015', name: 'Something Else' }, index)).toBe(
      'https://nigerianbanks.xyz/logo/zenith-bank.png',
    );
  });

  it('falls back to the name when the codes differ', () => {
    expect(logoFor({ code: '000014', name: 'ACCESS BANK' }, index)).toBe(
      'https://nigerianbanks.xyz/logo/access-bank.png',
    );
    expect(
      logoFor({ code: '090267', name: 'KUDA MICROFINANCE BANK' }, index),
    ).toBe('https://nigerianbanks.xyz/logo/kuda-bank.png');
  });

  it('knows the banks the two lists spell differently', () => {
    expect(logoFor({ code: '000013', name: 'GTBANK PLC' }, index)).toBe(
      'https://nigerianbanks.xyz/logo/guaranty-trust-bank.png',
    );
    expect(logoFor({ code: '100004', name: 'OPAY' }, index)).toBe(
      'https://nigerianbanks.xyz/logo/paycom.png',
    );
  });

  it('has no logo for an unknown bank, and never serves a plain-http one', () => {
    expect(
      logoFor({ code: '123456', name: 'Unheard Of MFB' }, index),
    ).toBeNull();
    expect(logoFor({ code: '999999', name: 'Shady Bank' }, index)).toBeNull();
  });
});
