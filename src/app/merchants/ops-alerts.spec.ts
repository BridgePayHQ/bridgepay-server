import {
  buildOpsDigest,
  naira,
  OpsAlertItem,
  OpsAlertKind,
  parseAlertRecipients,
} from './ops-alerts';

const names = new Map([
  ['m1', 'Grace Chapel <Lagos>'],
  ['m2', 'Ada Stores'],
]);

const transfer: OpsAlertItem = {
  kind: OpsAlertKind.TRANSFER_REVIEW,
  ref_id: 'w1',
  merchant_id: 'm1',
  summary: '₦5,000.00 to ADA OKORO (BPW-1): no answer from SafeHaven',
};
const credit: OpsAlertItem = {
  kind: OpsAlertKind.CREDIT_UNCONFIRMED,
  ref_id: 'c1',
  merchant_id: 'm2',
  summary: '₦1,000.00 announced (REF-1), not on SafeHaven’s statement',
};

describe('operations alert emails', () => {
  it('formats kobo as naira', () => {
    expect(naira(150_075)).toBe('₦1,500.75');
    expect(naira(0)).toBe('₦0.00');
  });

  it('groups new items by kind, money first, with links to the organisation', () => {
    const digest = buildOpsDigest([credit, transfer], {
      morning: false,
      merchantNames: names,
      adminUrl: 'https://admin.bridgepay.com.ng/',
    });

    expect(digest.subject).toBe(
      'BridgePay merchants: 2 new items need attention',
    );
    const transferAt = digest.text.indexOf('Transfers in review (1)');
    const creditAt = digest.text.indexOf(
      'Credits SafeHaven hasn’t confirmed (1)',
    );
    expect(transferAt).toBeGreaterThan(-1);
    expect(creditAt).toBeGreaterThan(transferAt);
    expect(digest.text).toContain(
      '- Ada Stores: ₦1,000.00 announced (REF-1), not on SafeHaven’s statement https://admin.bridgepay.com.ng/organisations/m2',
    );
    expect(digest.html).toContain(
      '<a href="https://admin.bridgepay.com.ng/organisations/m1">Grace Chapel &lt;Lagos&gt;</a>',
    );
    expect(digest.html).not.toContain('<Lagos>');
  });

  it('counts what it does not list in the morning summary', () => {
    const digest = buildOpsDigest([transfer], {
      morning: true,
      merchantNames: names,
      totals: { [OpsAlertKind.TRANSFER_REVIEW]: 30 },
    });
    expect(digest.subject).toBe(
      'BridgePay merchants: 30 items still need attention',
    );
    expect(digest.text).toContain('Transfers in review (30)');
    expect(digest.text).toContain('- and 29 more');
    // No admin URL configured: names without links.
    expect(digest.text).not.toContain('http');
  });

  it('uses the singular for one item', () => {
    expect(
      buildOpsDigest([transfer], { morning: false, merchantNames: names })
        .subject,
    ).toBe('BridgePay merchants: 1 new item needs attention');
  });

  it('reads the recipients list, dropping anything that isn’t an address', () => {
    expect(
      parseAlertRecipients(' ops@bridgepay.ng, finance@bridgepay.ng;bad , '),
    ).toEqual(['ops@bridgepay.ng', 'finance@bridgepay.ng']);
    expect(parseAlertRecipients(undefined)).toEqual([]);
  });
});
