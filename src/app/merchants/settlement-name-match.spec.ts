import { matchSettlementName } from './settlement-name-match';

describe('matchSettlementName', () => {
  const cac = 'LEKKI BAKES AND CONFECTIONERY LIMITED';

  it.each([
    ['LEKKI BAKES AND CONFECTIONERY LTD'],
    ['Lekki Bakes & Confectionery Limited'],
    ['LEKKI BAKES AND CONFECTIONERY NIG. LTD'],
    ['Lekki-Bakes and Confectionery Ltd.'],
    ['CONFECTIONERY LEKKI BAKES AND LTD'],
    // NIP cut it short
    ['LEKKI BAKES AND CONFECTIO'],
  ])('accepts %s', (name) => {
    expect(matchSettlementName(name, cac).matched).toBe(true);
  });

  it.each([
    ['OLUWASEUN ADEBAYO'],
    ['LEKKI BAKES LTD'],
    ['LEKKI BAKES AND CONFECTIONERY STORES LTD'],
    ['IKOYI BAKES AND CONFECTIONERY LIMITED'],
    ['LTD'],
    [''],
  ])('declines %s', (name) => {
    expect(matchSettlementName(name, cac).matched).toBe(false);
  });

  it('does not accept a short name as a cut-short one', () => {
    // "ABC" is the start of "ABC FOODS", but far too short to be sure.
    expect(matchSettlementName('ABC LTD', 'ABC FOODS LTD').matched).toBe(false);
  });

  it('says why, with the words it compared', () => {
    expect(
      matchSettlementName('Lekki Bakes Ltd', 'LEKKI BAKES LIMITED'),
    ).toEqual({
      matched: true,
      reason: 'The names are the same.',
      account_words: ['LEKKI', 'BAKES'],
      cac_words: ['LEKKI', 'BAKES'],
    });
  });
});
