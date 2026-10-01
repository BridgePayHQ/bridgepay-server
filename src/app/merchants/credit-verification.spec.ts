import {
  matchStatementCredit,
  nextCreditCheck,
  statementWindow,
  payerBankCodeFrom,
} from './credit-verification';

// Shaped like the sandbox statement rows of 30 Sep 2026.
const CREDIT = {
  _id: '6abd21eb872464002439d7cf',
  type: 'Credit',
  amount: 2000,
  paymentReference: '999240260930145123712329967197',
  narration:
    'Internal Fund Transfer|Customer payment|QA-FUND-1790779881324|PROVAREX',
};
const DEBIT = {
  _id: '6abd9b32962c730024b823fe',
  type: 'Debit',
  amount: 100,
  paymentReference: '999240260930232850808247276227',
  narration: 'Internal Fund Transfer|Sandbox Retail 0281: Drugs|BPW-01M3TAC',
};

describe('matchStatementCredit', () => {
  it('finds a credit by session id, payment reference, own id or a narration part', () => {
    const rows = [DEBIT, CREDIT];
    expect(
      matchStatementCredit(rows, {
        sessionId: '999240260930145123712329967197',
      }),
    ).toBe(CREDIT);
    expect(
      matchStatementCredit(rows, { transactionId: '6abd21eb872464002439d7cf' }),
    ).toBe(CREDIT);
    expect(
      matchStatementCredit(rows, { reference: 'QA-FUND-1790779881324' }),
    ).toBe(CREDIT);
  });

  it('never matches a debit, a reversal, or a partial narration', () => {
    expect(
      matchStatementCredit([DEBIT], {
        reference: '999240260930232850808247276227',
      }),
    ).toBeNull();
    expect(
      matchStatementCredit([{ ...CREDIT, isReversal: true }], {
        transactionId: CREDIT._id,
      }),
    ).toBeNull();
    // "QA-FUND" alone is not a whole narration part.
    expect(matchStatementCredit([CREDIT], { reference: 'QA-FUND' })).toBeNull();
  });

  it('matches nothing for a claim with no identifiers', () => {
    expect(matchStatementCredit([CREDIT], {})).toBeNull();
    expect(
      matchStatementCredit([CREDIT], { reference: '  ', sessionId: null }),
    ).toBeNull();
  });
});

describe('statementWindow and nextCreditCheck', () => {
  it('searches from two days before to a day after', () => {
    expect(statementWindow(new Date('2026-10-01T09:00:00Z'))).toEqual({
      fromDate: '2026-09-29',
      toDate: '2026-10-02',
    });
  });

  it('backs off, then checks hourly', () => {
    const now = new Date('2026-10-01T09:00:00Z');
    const minutes = (d: Date) => (d.getTime() - now.getTime()) / 60_000;
    expect(minutes(nextCreditCheck(0, now))).toBe(1);
    expect(minutes(nextCreditCheck(3, now))).toBe(10);
    expect(minutes(nextCreditCheck(40, now))).toBe(60);
  });
});

describe('payerBankCodeFrom', () => {
  it('reads the sending bank from a NIP session id', () => {
    expect(payerBankCodeFrom('000015261001062525582392359896')).toBe('000015');
    expect(payerBankCodeFrom('999240261001062525582392359896')).toBe('999240');
  });

  it('is null for anything that is not a NIP session id', () => {
    expect(payerBankCodeFrom(null)).toBeNull();
    expect(payerBankCodeFrom('6abdfcd5c418300024ae0b20')).toBeNull();
    expect(payerBankCodeFrom('QA-VERIFY-1790835922884')).toBeNull();
  });
});
