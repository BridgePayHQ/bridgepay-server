/**
 * The automatic half of the settlement account check: the name the bank
 * gives for the account must be the organisation's name as CAC holds it.
 *
 * The CAC name is the organisation's BridgePay account name: SafeHaven
 * opens the corporate sub-account from the CAC record (only the RC/BN
 * number is sent), so the name it returns is CAC's.
 *
 * Banks write the same company differently ("LEKKI BAKES LTD",
 * "Lekki Bakes Limited", "LEKKI BAKES NIG. LTD"), and NIP cuts long names
 * short. So both names are reduced to their words, legal-form words are
 * set aside, and the rest must be the same words, or one must be the other
 * cut short. Anything else is declined; a person still approves every
 * account that passes.
 */

/** Words that say what kind of company it is, not which company. */
const LEGAL_FORM = new Set([
  'LTD',
  'LIMITED',
  'PLC',
  'INC',
  'INCORPORATED',
  'LLC',
  'LLP',
  'CO',
  'COMPANY',
  'NIG',
  'NIGERIA',
  'NG',
  'RC',
  'BN',
  'THE',
  'GTE', // limited by guarantee
  'GUARANTEE',
  'BY',
]);

/** Names shorter than this (in letters) can't be matched as a cut-short name. */
const MIN_TRUNCATED_LETTERS = 18;

export interface NameMatch {
  matched: boolean;
  /** Why, in words an operations person can read. */
  reason: string;
  /** The words compared, after cleaning. */
  account_words: string[];
  cac_words: string[];
}

/** The name's words: upper case, & as AND, punctuation gone. */
export function nameWords(name: string): string[] {
  return name
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9 ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** The words that name the company, legal-form words left out. */
function coreWords(name: string): string[] {
  return nameWords(name).filter((w) => !LEGAL_FORM.has(w));
}

export function matchSettlementName(
  accountName: string,
  cacName: string,
): NameMatch {
  const account = coreWords(accountName);
  const cac = coreWords(cacName);
  const result = (matched: boolean, reason: string): NameMatch => ({
    matched,
    reason,
    account_words: account,
    cac_words: cac,
  });

  if (account.length === 0 || cac.length === 0) {
    return result(false, 'One of the names is empty.');
  }
  const a = account.join(' ');
  const c = cac.join(' ');
  if (a === c) return result(true, 'The names are the same.');

  const sameWords =
    account.length === cac.length &&
    [...account].sort().join(' ') === [...cac].sort().join(' ');
  if (sameWords) return result(true, 'The same words, in a different order.');

  // NIP and some banks cut long names short: the account name may be the
  // start of the CAC name, if long enough that it can't be another company.
  // Never the other way: extra words on the account are another name.
  if (
    a.length < c.length &&
    a.replace(/ /g, '').length >= MIN_TRUNCATED_LETTERS &&
    c.startsWith(a)
  ) {
    return result(true, 'The bank cut the CAC name short.');
  }
  return result(false, 'The account name is not the CAC name.');
}
