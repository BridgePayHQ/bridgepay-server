/**
 * Bank logos for the transfer screens. SafeHaven's bank list has a
 * `logoImage` field but leaves it empty, so logos come from a public
 * directory of Nigerian banks (code, name and logo URL per bank), matched
 * to SafeHaven's banks by NIP code first and by name second. A bank with
 * no match simply has no logo; the app shows its initials instead.
 */

/** The open-source directory at https://nigerianbanks.xyz (one JSON array). */
export const DEFAULT_BANK_LOGOS_URL = 'https://nigerianbanks.xyz';

export interface BankLogoEntry {
  name: string;
  code: string;
  logo: string;
}

/** Words that differ between two lists for the same bank. */
const NOISE = new Set([
  'plc',
  'limited',
  'ltd',
  'nigeria',
  'nig',
  'of',
  'the',
  'bank',
  'banks',
  'mfb',
  'microfinance',
  'company',
  'co',
]);

/** "ACCESS BANK PLC" and "Access Bank" both become "access". */
export function normaliseBankName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word && !NOISE.has(word))
    .join(' ');
}

/**
 * SafeHaven names the directory spells differently, both normalised. Only
 * pairs checked against the two lists are here.
 */
const ALIASES: Record<string, string> = {
  gtbank: 'guaranty trust',
  opay: 'opay digital services opay',
  'titan trust': 'titan',
  'stanbic ibtc ease wallet': 'stanbic ibtc',
  tajwallet: 'taj',
};

export interface BankLogoIndex {
  byCode: Map<string, string>;
  byName: Map<string, string>;
}

export function indexBankLogos(entries: BankLogoEntry[]): BankLogoIndex {
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const entry of entries) {
    if (!entry?.logo || !/^https:\/\//.test(entry.logo)) continue;
    if (entry.code && !byCode.has(entry.code))
      byCode.set(entry.code, entry.logo);
    const key = normaliseBankName(entry.name ?? '');
    if (key && !byName.has(key)) byName.set(key, entry.logo);
  }
  return { byCode, byName };
}

/** The logo for one of SafeHaven's banks, or null when none matches. */
export function logoFor(
  bank: { code: string; name: string },
  index: BankLogoIndex,
): string | null {
  const name = normaliseBankName(bank.name);
  return (
    index.byCode.get(bank.code) ??
    index.byName.get(name) ??
    index.byName.get(ALIASES[name] ?? '') ??
    null
  );
}
