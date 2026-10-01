/**
 * Safe Haven MFB's KYC levels: what each lets an account send, and what it
 * takes to reach it. Safe Haven's API reference publishes no limits; these
 * are from "Understanding the Different Levels of KYC on Safe Haven MFB"
 * (Sudo, Safe Haven's sister company, 12 Jan 2024):
 * https://blog.sudo.africa/understanding-the-different-levels-of-kyc-on-safe-haven-mfb/
 *
 * That guide says "all business accounts fall under tier 3", and the
 * organisations' corporate sub-accounts read as level 3 by name enquiry.
 *
 * Transfers are capped at these numbers whatever the shared tiers
 * collection says, so a transfer never passes our checks only to be refused
 * by Safe Haven. Confirm them with the Safe Haven account manager and change
 * them here if Safe Haven agrees different limits for BridgePay.
 */
export interface SafeHavenKycLevel {
  level: 1 | 2 | 3;
  single_limit_kobo: number;
  daily_limit_kobo: number;
  requirements: string[];
}

export const SAFEHAVEN_KYC_LEVELS: Record<1 | 2 | 3, SafeHavenKycLevel> = {
  1: {
    level: 1,
    single_limit_kobo: 10_000 * 100,
    daily_limit_kobo: 50_000 * 100,
    requirements: [
      'BVN',
      'Full name and date of birth',
      'Contact details',
      'Occupation',
    ],
  },
  2: {
    level: 2,
    single_limit_kobo: 100_000 * 100,
    daily_limit_kobo: 200_000 * 100,
    requirements: ['Everything for Level 1', 'NIN slip', 'Utility bill'],
  },
  3: {
    level: 3,
    single_limit_kobo: 1_000_000 * 100,
    daily_limit_kobo: 10_000_000 * 100,
    requirements: [
      'Everything for Level 2',
      'Government-issued ID card',
      'Signature',
      'Passport photograph',
      'Registered business (all business accounts are Level 3)',
    ],
  },
};

/** Safe Haven's level for a KYC level read by name enquiry (unknown → 1). */
export function safeHavenLevel(kycLevel: number | null): SafeHavenKycLevel {
  const level = Math.min(Math.max(Math.trunc(kycLevel ?? 1), 1), 3) as
    1 | 2 | 3;
  return SAFEHAVEN_KYC_LEVELS[level];
}

/** The stricter of two caps (null = no cap). */
export function stricter(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}
