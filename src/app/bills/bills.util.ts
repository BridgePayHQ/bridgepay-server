import type { VasPayment } from '@common/http/safehaven/resources/vas/vas.resource';

export enum BillType {
  ELECTRICITY = 'electricity',
  AIRTIME = 'airtime',
  DATA = 'data',
  CABLE = 'cable',
}

/** SafeHaven's identifier for each kind of bill. */
export const BILL_SERVICE_IDENTIFIER: Record<BillType, string> = {
  [BillType.ELECTRICITY]: 'UTILITY',
  [BillType.AIRTIME]: 'AIRTIME',
  [BillType.DATA]: 'DATA',
  [BillType.CABLE]: 'CABLETV',
};

export const BILL_LABEL: Record<BillType, string> = {
  [BillType.ELECTRICITY]: 'Electricity',
  [BillType.AIRTIME]: 'Airtime',
  [BillType.DATA]: 'Data',
  [BillType.CABLE]: 'Cable TV',
};

const CUSTOMER_NUMBER: Record<BillType, { pattern: RegExp; message: string }> = {
  [BillType.ELECTRICITY]: {
    pattern: /^\d{6,20}$/,
    message: 'Enter a valid meter number.',
  },
  [BillType.AIRTIME]: {
    pattern: /^0[789]\d{9}$/,
    message: 'Enter a valid 11-digit phone number.',
  },
  [BillType.DATA]: {
    pattern: /^0[789]\d{9}$/,
    message: 'Enter a valid 11-digit phone number.',
  },
  [BillType.CABLE]: {
    pattern: /^\d{6,20}$/,
    message: 'Enter a valid smart card number.',
  },
};

/** The problem with a customer number, or null when it looks right. */
export function customerNumberProblem(type: BillType, value: string): string | null {
  const rule = CUSTOMER_NUMBER[type];
  return rule.pattern.test(value) ? null : rule.message;
}

export type VasOutcome = 'completed' | 'failed' | 'reversed' | 'pending';

const SUCCESS = /^(success|successful|succeeded|completed?|delivered)$/i;
const FAILURE = /^(fail|failed|declined|rejected|reversed|cancelled|canceled)$/i;
const REVERSED = /^(revers(ed|al)|refunded)$/i;

/**
 * What a SafeHaven answer means for the customer's money. SafeHaven documents
 * only "successful" and "DEBITED", so anything else stays pending. A failure
 * counts only when the money is known to be safe: it was never debited
 * ('failed'), or SafeHaven says it sent it back ('reversed': a reversed
 * status, or a failure carrying the reversal's payment reference). Prepaid
 * electricity is complete only once the token exists, because the token is
 * what the customer bought.
 */
export function readVasOutcome(answer: VasPayment, needsToken: boolean): VasOutcome {
  const status = answer.transactionStatus ?? answer.status ?? '';
  if (SUCCESS.test(status)) {
    return needsToken && !answer.utilityToken ? 'pending' : 'completed';
  }
  const payment = answer.paymentStatus ?? '';
  if (REVERSED.test(status) || REVERSED.test(payment)) return 'reversed';
  if (FAILURE.test(status)) {
    if (answer.reversalPaymentReference) return 'reversed';
    return payment && !/^debited$/i.test(payment) ? 'failed' : 'pending';
  }
  return 'pending';
}

export function isPrepaid(vendType: unknown): boolean {
  return typeof vendType === 'string' && /prepaid/i.test(vendType);
}
