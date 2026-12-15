import { nairaToKobo } from '@common/utils/money.util';
import { bankChargeEstimate } from '../merchants/transfer-pricing';
import {
  DEFAULT_SCHEDULE,
  type PricingSchedule,
} from '../pricing/pricing-schedule';
import { TransactionType } from '../transactions/schemas/transaction.schema';

/**
 * SafeHaven's own charges on a consumer transfer (P0.3).
 *
 * The estimate is only used to HOLD money before a transfer is sent, so the
 * wallet can never be taken below zero by charges read afterwards. The
 * charge actually booked always comes from SafeHaven's answer
 * (`fees` + `vat` + `stampDuty`), never from this table.
 *
 * Interbank (NIP): the bank partner's fee plus VAT on it, from the live fee
 * schedule's `bank_charge_estimate` (pricing/pricing-schedule.ts, edited on
 * the admin Pricing page; FeeService.estimateBankChargeKobo passes it in).
 * Book (SafeHaven to SafeHaven): no bank fee and no VAT, so nothing is held.
 */
export function estimateSafeHavenChargeKobo(
  type: TransactionType,
  amountKobo: number,
  schedule?: PricingSchedule,
): number {
  if (type !== TransactionType.BANK_TRANSFER) return 0;
  const charge = bankChargeEstimate(amountKobo, schedule);
  return charge.fee_kobo + charge.vat_kobo;
}

/**
 * Stamp duty estimate for a transfer (interbank only; book transfers carry
 * none): the schedule's `stamp_duty` (the sheet: ₦50 from ₦10,000 upward).
 */
export function stampDutyEstimateKobo(
  type: TransactionType,
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  if (type !== TransactionType.BANK_TRANSFER) return 0;
  const duty = schedule.stamp_duty;
  return amountKobo >= duty.from_kobo ? duty.fee_kobo : 0;
}

export interface SafeHavenCharges {
  fees_naira: number;
  vat_naira: number;
  stamp_duty_naira: number;
  total_kobo: number;
}

/**
 * The charges SafeHaven reported in a transfer or status-query answer, or
 * null when the answer carries none of the fields (then the real charge is
 * unknown and the hold is kept).
 */
export function chargesFromAnswer(
  answer: Record<string, unknown> | null | undefined,
): SafeHavenCharges | null {
  if (!answer) return null;
  const has = ['fees', 'vat', 'stampDuty'].some(
    (k) => answer[k] !== undefined && answer[k] !== null,
  );
  if (!has) return null;
  const num = (v: unknown) => {
    const n = typeof v === 'string' ? Number(v) : (v as number);
    return typeof n === 'number' && Number.isFinite(n) ? n : 0;
  };
  const fees = num(answer.fees);
  const vat = num(answer.vat);
  const stampDuty = num(answer.stampDuty);
  return {
    fees_naira: fees,
    vat_naira: vat,
    stamp_duty_naira: stampDuty,
    // Each component to kobo before summing: float naira sums drift.
    total_kobo: nairaToKobo(fees) + nairaToKobo(vat) + nairaToKobo(stampDuty),
  };
}
