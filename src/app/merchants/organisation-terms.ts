import { OrganisationType } from './schemas/merchant.schema';

/**
 * The words for money coming in. A non-profit receives gifts from donors; a
 * business collects payments from customers. The ledger is the same either
 * way (a `Donation` record credited to a purpose); only what staff read
 * differs.
 */
export interface IncomingTerms {
  notificationTitle: string;
  /** "Ada O. gave ₦5,000 to General." / "Ada O. paid ₦5,000 into General." */
  notificationMessage: (
    payerName: string | null,
    amount: string,
    purposeName: string,
  ) => string;
  /** CSV export column headings. */
  payerColumn: string;
  payerEmailColumn: string;
}

const NON_PROFIT_TERMS: IncomingTerms = {
  notificationTitle: 'Gift received',
  notificationMessage: (payer, amount, purpose) =>
    `${payer ?? 'An anonymous donor'} gave ${amount} to ${purpose}.`,
  payerColumn: 'Donor',
  payerEmailColumn: 'Donor email',
};

const BUSINESS_TERMS: IncomingTerms = {
  notificationTitle: 'Payment received',
  notificationMessage: (payer, amount, purpose) =>
    `${payer ?? 'A customer'} paid ${amount} into ${purpose}.`,
  payerColumn: 'Paid by',
  payerEmailColumn: 'Payer email',
};

/** Anything that is not a business reads as a non-profit, as it did before the split. */
export function incomingTerms(
  type: OrganisationType | string | null | undefined,
): IncomingTerms {
  return type === OrganisationType.BUSINESS ? BUSINESS_TERMS : NON_PROFIT_TERMS;
}
