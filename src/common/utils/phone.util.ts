/**
 * Any Nigerian form to E.164 (+234XXXXXXXXXX), which SafeHaven requires.
 * Handles "0812345678", "8012345678", "2348012345678", "+2348012345678".
 */
export function toE164(phone: string): string {
  if (!phone) return phone;
  if (phone.startsWith('+')) return phone; // already E.164
  if (phone.startsWith('234')) return '+' + phone; // missing leading +
  if (phone.startsWith('0')) return '+234' + phone.substring(1); // local 0XX
  return '+234' + phone; // bare digits
}

export interface SplitPhone {
  phone_country_code: string;
  phone_number: string;
}

/**
 * A phone number as its country code and the rest. A number without a
 * leading + is taken to be Nigerian and kept as given.
 */
export function splitPhone(phone: string): SplitPhone {
  if (!phone) return { phone_country_code: '+234', phone_number: '' };
  if (phone.startsWith('+')) {
    // e.g. +2348012345678 → code: +234, number: 8012345678
    return {
      phone_country_code: phone.substring(0, 4),
      phone_number: phone.substring(4),
    };
  }
  return { phone_country_code: '+234', phone_number: phone };
}
