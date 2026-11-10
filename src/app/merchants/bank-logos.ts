import { BANK_LOGO_FILES, type BankLogoFile } from './bank-logos.manifest';

/**
 * Bank logos for the transfer screens, hosted by BridgePay. SafeHaven's
 * bank list has a `logoImage` field but leaves it empty, so the logos were
 * copied from the public Nigerian banks directory into public/bank-logos/
 * (scripts/fetch-bank-logos.js) and are served from there at
 * /public/bank-logos/<file>. Each of SafeHaven's banks is matched to a
 * file by NIP code, then by name, then by a short list of checked
 * aliases. A bank with no match has no logo; the app shows its initials.
 */

/** Where the server serves public/bank-logos/ (see useStaticAssets in main.ts). */
export const BANK_LOGOS_PATH = '/public/bank-logos/';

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
export function normaliseBankName(name: string | null | undefined): string {
  return (name ?? '')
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

/** Code → logo path and normalised name → logo path. */
export interface BankLogoIndex {
  byCode: Map<string, string>;
  byName: Map<string, string>;
}

/** Only plain file names inside public/bank-logos/ are ever served. */
const SAFE_FILE = /^[a-z0-9][a-z0-9._-]*\.png$/;

export function indexBankLogos(files: readonly BankLogoFile[]): BankLogoIndex {
  const byCode = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const entry of files) {
    if (!entry?.file || !SAFE_FILE.test(entry.file)) continue;
    const path = BANK_LOGOS_PATH + entry.file;
    if (entry.code && !byCode.has(entry.code)) byCode.set(entry.code, path);
    const key = normaliseBankName(entry.name ?? '');
    if (key && !byName.has(key)) byName.set(key, path);
  }
  return { byCode, byName };
}

/** The hosted logos, indexed once. */
export const BANK_LOGOS: BankLogoIndex = indexBankLogos(BANK_LOGO_FILES);

/**
 * The logo path for one of SafeHaven's banks, relative to the server's
 * origin (the app adds its API host), or null when none matches.
 */
export function logoFor(
  bank: { code?: string | null; name?: string | null },
  index: BankLogoIndex = BANK_LOGOS,
): string | null {
  const name = normaliseBankName(bank.name);
  return (
    (bank.code ? index.byCode.get(bank.code) : undefined) ??
    (name ? index.byName.get(name) : undefined) ??
    index.byName.get(ALIASES[name] ?? '') ??
    null
  );
}

/**
 * The whole index as plain objects, for apps with no bank list of their own
 * (the admin dashboard): code → logo path and normalised name → logo path,
 * the checked aliases folded in. The app normalises a bank name the same way
 * as normaliseBankName before looking it up.
 */
export function bankLogoDirectory(index: BankLogoIndex = BANK_LOGOS): {
  by_code: Record<string, string>;
  by_name: Record<string, string>;
} {
  const byName = Object.fromEntries(index.byName);
  for (const [alias, target] of Object.entries(ALIASES)) {
    const path = index.byName.get(target);
    if (path && !(alias in byName)) byName[alias] = path;
  }
  return { by_code: Object.fromEntries(index.byCode), by_name: byName };
}
