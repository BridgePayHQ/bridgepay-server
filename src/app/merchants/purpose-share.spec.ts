import {
  isShareToken,
  newShareCode,
  newShareToken,
  payLinkEmbedUrl,
  payLinkUrl,
  progressPercent,
  shareCodesIn,
} from './purpose-share';

describe('pocket share links', () => {
  it('makes tokens and codes of the expected shape, different each time', () => {
    const tokens = new Set(Array.from({ length: 50 }, newShareToken));
    const codes = Array.from({ length: 50 }, newShareCode);

    expect(tokens.size).toBe(50);
    for (const token of tokens) expect(isShareToken(token)).toBe(true);
    // No 0, O, 1, I or L: nothing a payer could misread.
    for (const code of codes) expect(code).toMatch(/^BP-[A-HJKMNP-Z2-9]{6}$/);
  });

  it('accepts only something shaped like a token', () => {
    expect(isShareToken('short')).toBe(false);
    expect(isShareToken('a'.repeat(23))).toBe(false);
    expect(isShareToken('../../../etc/passwd.....')).toBe(false);
    expect(isShareToken(undefined)).toBe(false);
  });

  it('reads a code out of a narration whatever the bank did to it', () => {
    expect(shareCodesIn('BP-7K2QXM school fees')).toEqual(['BP-7K2QXM']);
    expect(shareCodesIn('trf/bp7k2qxm/ada')).toEqual(['BP-7K2QXM']);
    expect(shareCodesIn('fees BP 7K2QXM')).toEqual(['BP-7K2QXM']);
    expect(shareCodesIn('Internal Fund Transfer|bp-7k2qxm|ref')).toEqual([
      'BP-7K2QXM',
    ]);
  });

  it('finds no code where there is none', () => {
    expect(shareCodesIn(null)).toEqual([]);
    expect(shareCodesIn('Sunday offering')).toEqual([]);
    // Part of a longer word or reference, not a code on its own.
    expect(shareCodesIn('ABP-7K2QXM')).toEqual([]);
    expect(shareCodesIn('BP-7K2QXMN9')).toEqual([]);
    // BridgePay's own references are longer and use other letters.
    expect(shareCodesIn('BPT-SWP-01JABCDEFGH')).toEqual([]);
    // 0, 1, I, L and O are never in a code.
    expect(shareCodesIn('BP-0O1ILX')).toEqual([]);
  });

  it('builds the page address from the configured base, or the default', () => {
    expect(payLinkUrl(undefined, 'tok')).toBe('https://bridgepay.com.ng/pay/tok');
    expect(payLinkUrl('  ', 'tok')).toBe('https://bridgepay.com.ng/pay/tok');
    expect(payLinkUrl('https://pay.example.test/p//', 'tok')).toBe(
      'https://pay.example.test/p/tok',
    );
    expect(payLinkEmbedUrl(undefined, 'tok')).toBe(
      'https://bridgepay.com.ng/pay/tok/embed',
    );
  });

  it('works out progress as a whole percentage, rounded down', () => {
    expect(progressPercent(0, 500_000)).toBe(0);
    expect(progressPercent(325_000, 500_000)).toBe(65);
    // Never "100%" a kobo short of the target.
    expect(progressPercent(499_999, 500_000)).toBe(99);
    expect(progressPercent(500_000, 500_000)).toBe(100);
    expect(progressPercent(750_000, 500_000)).toBe(150);
    expect(progressPercent(100, null)).toBeNull();
    expect(progressPercent(100, 0)).toBeNull();
  });
});
