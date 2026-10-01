/**
 * How to look a payout or sweep up in SafeHaven's status query: by the
 * session id SafeHaven gave us, or, if it never gave one (some book
 * transfers, a lost answer), by our own payment reference.
 */
export function statusQueryKey(record: {
  provider_session_id?: string | null;
  reference: string;
}): { sessionId: string } | { paymentReference: string } {
  return record.provider_session_id
    ? { sessionId: record.provider_session_id }
    : { paymentReference: record.reference };
}
