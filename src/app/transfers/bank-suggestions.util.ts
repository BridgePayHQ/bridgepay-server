import { BANK_LOGO_FILES } from '../merchants/bank-logos.manifest';
import { BANK_LOGOS_PATH, logoFor } from '../merchants/bank-logos';
import { ACCOUNT_NUMBER_PATTERN } from '../../common/constants/patterns';

export interface SuggestableBank {
  name: string;
  bankCode: string;
  nubanCode?: string | null;
}

/** Weights from the CBN's revised NUBAN standard, section 3.1. */
const NUBAN_WEIGHTS = [3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3, 3, 7, 3];

/** NIBSS institution code → the 3-digit CBN code of a deposit money bank. */
const NIP_TO_CBN_CODE: Readonly<Record<string, string>> = {
  '000001': '232',
  '000002': '082',
  '000003': '214',
  '000004': '033',
  '000006': '301',
  '000007': '070',
  '000008': '076',
  '000009': '023',
  '000010': '050',
  '000011': '215',
  '000012': '221',
  '000013': '058',
  '000014': '044',
  '000015': '057',
  '000016': '011',
  '000017': '035',
  '000018': '032',
  '000021': '068',
  '000022': '100',
  '000023': '101',
  '000025': '102',
  '000026': '302',
  '000027': '103',
  '000029': '303',
  '000030': '104',
  '000031': '105',
  '000034': '106',
  '000036': '107',
};

/** These commonly use the customer's phone number as the account number. */
const PHONE_ACCOUNT_LOGOS = new Set([
  'paycom.png',
  'palmpay.png',
  'moniepoint-mfb-ng.png',
]);
const PHONE_ACCOUNT_CODES = new Set([
  '100004',
  '999992',
  '100033',
  '999991',
  '090405',
  '50515',
]);
const PHONE_LIKE_ACCOUNT = /^[789][01]\d{8}$/;

/** Widely used institutions are tried before the long tail of small ones. */
const POPULAR_INSTITUTION_LOGOS = new Set([
  'kuda-bank.png',
  'fairmoney-microfinance-bank.png',
  'vfd.png',
  'rubies-mfb.png',
  'mint-mfb.png',
  'sparkle-microfinance-bank.png',
  'safe-haven-mfb.png',
]);

const CODE_BY_LOGO = new Map(
  BANK_LOGO_FILES.map((entry) => [entry.file, entry.code]),
);

function logoFile(bank: SuggestableBank): string | null {
  const path = logoFor({ code: bank.bankCode, name: bank.name });
  return path ? path.slice(BANK_LOGOS_PATH.length) : null;
}

function cleanInstitutionCode(code: string | null | undefined): string | null {
  const value = code?.trim() ?? '';
  // The public directory pads a few 3-digit codes, e.g. "00103".
  if (/^00\d{3}$/.test(value)) return value.slice(2);
  return /^(\d{3}|\d{5})$/.test(value) ? value : null;
}

/** The CBN institution code for a bank, when one is known. */
export function institutionCodeFor(bank: SuggestableBank): string | null {
  const fromProvider = cleanInstitutionCode(bank.nubanCode);
  if (fromProvider) return fromProvider;

  const mapped = NIP_TO_CBN_CODE[bank.bankCode];
  if (mapped) return mapped;

  const direct = cleanInstitutionCode(bank.bankCode);
  if (direct) return direct;

  // An unmapped 000xxx bank must not borrow a similarly named institution.
  if (bank.bankCode.startsWith('000')) return null;
  const file = logoFile(bank);
  return file ? cleanInstitutionCode(CODE_BY_LOGO.get(file)) : null;
}

/**
 * Whether a 10-digit account number has a valid check digit for an institution.
 * 3-digit bank codes get three leading zeros; 5-digit codes a leading 9.
 */
export function isValidNuban(
  accountNumber: string,
  institutionCode: string,
): boolean {
  if (!ACCOUNT_NUMBER_PATTERN.test(accountNumber)) return false;

  let prefix: string;
  if (/^\d{3}$/.test(institutionCode)) prefix = `000${institutionCode}`;
  else if (/^\d{5}$/.test(institutionCode)) prefix = `9${institutionCode}`;
  else return false;

  const digits = `${prefix}${accountNumber.slice(0, 9)}`;
  const sum = NUBAN_WEIGHTS.reduce(
    (total, weight, index) => total + Number(digits[index]) * weight,
    0,
  );
  return (10 - (sum % 10)) % 10 === Number(accountNumber[9]);
}

/**
 * Banks worth checking for this number, most likely first: banks this user has
 * already paid it at, phone-number wallets, then check-digit matches.
 */
export function rankBankCandidates<T extends SuggestableBank>(
  accountNumber: string,
  banks: readonly T[],
  usedBankCodes: readonly string[] = [],
): T[] {
  const ranked = new Map<string, T>();
  const add = (bank: T | undefined) => {
    if (bank && !ranked.has(bank.bankCode)) ranked.set(bank.bankCode, bank);
  };

  for (const code of usedBankCodes) {
    add(banks.find((bank) => bank.bankCode === code));
  }

  if (PHONE_LIKE_ACCOUNT.test(accountNumber)) {
    for (const bank of banks) {
      const file = logoFile(bank);
      if (
        PHONE_ACCOUNT_CODES.has(bank.bankCode) ||
        (file && PHONE_ACCOUNT_LOGOS.has(file))
      ) {
        add(bank);
      }
    }
  }

  const matches = banks.flatMap((bank) => {
    const code = institutionCodeFor(bank);
    return code && isValidNuban(accountNumber, code) ? [{ bank, code }] : [];
  });

  matches.filter(({ code }) => code.length === 3).forEach(({ bank }) => add(bank));

  const institutions = matches.filter(({ code }) => code.length === 5);
  institutions
    .filter(({ bank }) => POPULAR_INSTITUTION_LOGOS.has(logoFile(bank) ?? ''))
    .forEach(({ bank }) => add(bank));
  institutions.forEach(({ bank }) => add(bank));

  return [...ranked.values()];
}
