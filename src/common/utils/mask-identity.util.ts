/** Digits left visible at each end of a BVN or NIN. */
const VISIBLE_EACH_END = 3;

/**
 * "22312345901" → "223*****901". Staff see enough to match a customer's
 * number without seeing it all; the full value needs an audited reveal.
 */
export function maskIdentityNumber(value: string | null | undefined): string | null {
  if (!value) return null;
  const text = String(value);
  if (text.length <= VISIBLE_EACH_END * 2) return '*'.repeat(text.length);
  return (
    text.slice(0, VISIBLE_EACH_END) +
    '*'.repeat(text.length - VISIBLE_EACH_END * 2) +
    text.slice(-VISIBLE_EACH_END)
  );
}

/** A copy of a stored person with its identity number masked. */
export function withMaskedIdentity<T extends { identity_number?: string | null }>(
  record: T,
): T {
  const plain =
    typeof (record as { toObject?: () => T }).toObject === 'function'
      ? (record as unknown as { toObject: () => T }).toObject()
      : { ...record };
  return { ...plain, identity_number: maskIdentityNumber(plain.identity_number) };
}
