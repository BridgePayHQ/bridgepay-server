/**
 * Emails to operations about merchant money that needs a person:
 * what counts, and how the digest reads. Sending lives in
 * MerchantOpsAlertsService.
 */

export enum OpsAlertKind {
  ORGANISATION_PENDING = 'organisation_pending',
  TRANSFER_REVIEW = 'transfer_review',
  CREDIT_UNCONFIRMED = 'credit_unconfirmed',
  FEE_SWEEP_REVIEW = 'fee_sweep_review',
  GIFT_REVIEW = 'gift_review',
  DOCUMENT_REVIEW = 'document_review',
  CLOSURE_REQUESTED = 'closure_requested',
  /** A user's credit webhook SafeHaven's statement never confirmed (P0.6). */
  CONSUMER_CREDIT_UNCONFIRMED = 'consumer_credit_unconfirmed',
  /** A user's wallet below zero after a SafeHaven charge (P0.8). */
  WALLET_OVERDRAWN = 'wallet_overdrawn',
  /** A customer's money held (transfer, payment request, gift) or a refund not back, needing a person. */
  CONSUMER_MONEY_HELD = 'consumer_money_held',
  /** A customer fee or penalty sweep SafeHaven never settled. */
  CONSUMER_SWEEP_STUCK = 'consumer_sweep_stuck',
}

/** Headings in the email, in this order. */
export const OPS_ALERT_HEADINGS: Record<OpsAlertKind, string> = {
  [OpsAlertKind.TRANSFER_REVIEW]: 'Transfers in review',
  [OpsAlertKind.CREDIT_UNCONFIRMED]: 'Credits SafeHaven hasn’t confirmed',
  [OpsAlertKind.FEE_SWEEP_REVIEW]: 'Fee sweeps in review',
  [OpsAlertKind.GIFT_REVIEW]: 'Payments received that need checking',
  [OpsAlertKind.ORGANISATION_PENDING]: 'Organisations waiting for approval',
  [OpsAlertKind.DOCUMENT_REVIEW]: 'Documents to check',
  [OpsAlertKind.CLOSURE_REQUESTED]: 'Organisations asking to close',
  [OpsAlertKind.CONSUMER_CREDIT_UNCONFIRMED]:
    'Customer credits SafeHaven hasn’t confirmed (nothing credited)',
  [OpsAlertKind.WALLET_OVERDRAWN]: 'Customer wallets below zero',
  [OpsAlertKind.CONSUMER_MONEY_HELD]: 'Customer money held or refunds not back (still being checked with SafeHaven)',
  [OpsAlertKind.CONSUMER_SWEEP_STUCK]: 'Customer fee sweeps SafeHaven hasn’t settled',
};

export interface OpsAlertItem {
  kind: OpsAlertKind;
  ref_id: string;
  merchant_id: string;
  /** One line for the email, without the organisation's name. */
  summary: string;
  /**
   * For items that aren't an organisation's (customer wallets): the name
   * shown instead of the organisation's, and the admin app path linked.
   */
  label?: string;
  link_path?: string;
}

export function naira(kobo: number): string {
  return `₦${(kobo / 100).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export interface OpsDigest {
  subject: string;
  text: string;
  html: string;
}

/**
 * The email for a set of items. `morning` is the 08:00 summary of
 * everything still open; otherwise it announces new items.
 */
export function buildOpsDigest(
  items: OpsAlertItem[],
  opts: {
    morning: boolean;
    merchantNames: Map<string, string>;
    /** Admin app base URL; links are left out when unset. */
    adminUrl?: string | null;
    /** Total per kind when `items` is a sample of a longer list. */
    totals?: Partial<Record<OpsAlertKind, number>>;
  },
): OpsDigest {
  const base = opts.adminUrl?.replace(/\/+$/, '') || null;
  const groups = (Object.keys(OPS_ALERT_HEADINGS) as OpsAlertKind[])
    .map((kind) => ({
      kind,
      items: items.filter((i) => i.kind === kind),
      total: opts.totals?.[kind] ?? items.filter((i) => i.kind === kind).length,
    }))
    .filter((g) => g.total > 0);
  const count = groups.reduce((n, g) => n + g.total, 0);

  const subject = opts.morning
    ? `BridgePay merchants: ${count} item${count === 1 ? '' : 's'} still need${count === 1 ? 's' : ''} attention`
    : `BridgePay merchants: ${count} new item${count === 1 ? '' : 's'} need${count === 1 ? 's' : ''} attention`;
  const intro = opts.morning
    ? 'Good morning. These are still open:'
    : 'These need someone from operations:';

  const name = (i: OpsAlertItem) =>
    i.label ?? opts.merchantNames.get(i.merchant_id) ?? 'Unknown organisation';
  const link = (i: OpsAlertItem) =>
    base ? `${base}${i.link_path ?? `/organisations/${i.merchant_id}`}` : null;

  const text = [
    intro,
    ...groups.flatMap((g) => [
      '',
      `${OPS_ALERT_HEADINGS[g.kind]} (${g.total})`,
      ...g.items.map((i) => {
        const l = link(i);
        return `- ${name(i)}: ${i.summary}${l ? ` ${l}` : ''}`;
      }),
      ...(g.total > g.items.length
        ? [`- and ${g.total - g.items.length} more`]
        : []),
    ]),
    '',
    'Open the admin app’s organisation ledger to settle each one.',
  ].join('\n');

  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    ...groups.map(
      (g) =>
        `<h3 style="margin:16px 0 4px">${escapeHtml(OPS_ALERT_HEADINGS[g.kind])} (${g.total})</h3><ul style="margin:0;padding-left:20px">${g.items
          .map((i) => {
            const l = link(i);
            const label = escapeHtml(name(i));
            return `<li>${l ? `<a href="${escapeHtml(l)}">${label}</a>` : label}: ${escapeHtml(i.summary)}</li>`;
          })
          .join('')}${
          g.total > g.items.length
            ? `<li>and ${g.total - g.items.length} more</li>`
            : ''
        }</ul>`,
    ),
    '<p style="margin-top:16px">Open the admin app’s organisation ledger to settle each one.</p>',
  ].join('');

  return { subject, text, html };
}

/** MERCHANT_OPS_ALERT_EMAILS: comma- or space-separated addresses. */
export function parseAlertRecipients(
  value: string | undefined | null,
): string[] {
  return (value ?? '')
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
}
