import { existsSync } from 'fs';
import { join } from 'path';
import { BANK_LOGO_FILES } from './bank-logos.manifest';
import {
  BANK_LOGOS_PATH,
  indexBankLogos,
  logoFor,
  normaliseBankName,
} from './bank-logos';

const FILES = [
  { name: 'Access Bank', code: '044', file: 'access-bank.png' },
  { name: 'Zenith Bank', code: '000015', file: 'zenith-bank.png' },
  { name: 'Kuda Bank', code: '50211', file: 'kuda-bank.png' },
  { name: 'Guaranty Trust Bank', code: '058', file: 'guaranty-trust-bank.png' },
  {
    name: 'OPay Digital Services Limited (OPay)',
    code: '999992',
    file: 'paycom.png',
  },
  { name: 'Sneaky Bank', code: '999999', file: '../../.env' },
];

describe('bank logos', () => {
  const index = indexBankLogos(FILES);
  const path = (file: string) => BANK_LOGOS_PATH + file;

  it('normalises names so two lists agree on the same bank', () => {
    expect(normaliseBankName('ACCESS BANK PLC')).toBe('access');
    expect(normaliseBankName('Access Bank')).toBe('access');
    expect(normaliseBankName('KUDA MICROFINANCE BANK')).toBe('kuda');
    expect(normaliseBankName('First Bank of Nigeria')).toBe('first');
  });

  it('matches by NIP code first, with our own path', () => {
    expect(logoFor({ code: '000015', name: 'Something Else' }, index)).toBe(
      '/public/bank-logos/zenith-bank.png',
    );
  });

  it('falls back to the name when the codes differ', () => {
    expect(logoFor({ code: '000014', name: 'ACCESS BANK' }, index)).toBe(
      path('access-bank.png'),
    );
    expect(
      logoFor({ code: '090267', name: 'KUDA MICROFINANCE BANK' }, index),
    ).toBe(path('kuda-bank.png'));
  });

  it('knows the banks the two lists spell differently', () => {
    expect(logoFor({ code: '000013', name: 'GTBANK PLC' }, index)).toBe(
      path('guaranty-trust-bank.png'),
    );
    expect(logoFor({ code: '100004', name: 'OPAY' }, index)).toBe(
      path('paycom.png'),
    );
  });

  it('has no logo for an unknown bank, and never a path out of the folder', () => {
    expect(
      logoFor({ code: '123456', name: 'Unheard Of MFB' }, index),
    ).toBeNull();
    expect(logoFor({ code: '999999', name: 'Sneaky Bank' }, index)).toBeNull();
  });

  it('every file in the manifest is in public/bank-logos', () => {
    const missing = BANK_LOGO_FILES.filter(
      (f) => !existsSync(join(process.cwd(), 'public', 'bank-logos', f.file)),
    );
    expect(missing).toEqual([]);
    expect(BANK_LOGO_FILES.length).toBeGreaterThan(200);
  });

  it('uses the hosted set by default', () => {
    expect(logoFor({ code: '000015', name: 'ZENITH BANK' })).toBe(
      path('zenith-bank.png'),
    );
  });
});
