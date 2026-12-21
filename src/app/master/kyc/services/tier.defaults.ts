import { TierLevel, TierAccountType } from '../schemas/tier.schema';
import { DEFAULT_SCHEDULE, type LimitTier } from '@app/pricing/pricing-schedule';

/** Above this, a balance cap reads as "Unlimited" (no cap is stored as this). */
export const NO_BALANCE_CAP_KOBO = 99999999999;

/** The code's starting limits for a tier, in the tier document's shape. */
function limitsOf(key: LimitTier) {
  const t = DEFAULT_SCHEDULE.transfer_limits[key];
  return {
    daily_limit: t.daily_kobo,
    max_balance: t.max_balance_kobo ?? NO_BALANCE_CAP_KOBO,
    single_limit: t.single_kobo,
    card_limit_per_day_usd: 0,
    card_limit_per_month_usd: 0,
    card_balance_limit_usd: 0,
  };
}

// Names, descriptions and requirements of each tier (personal tiers: the
// PRD's Individual Account table). The limits in force are
// not set here: they are part of the approved pricing schedule (admin
// dashboard, Pricing page: proposed, then approved by a second Super Admin).
// The limits below only seed new tier records.
export const DEFAULT_TIERS = [
  // ─── Individual Tiers ────────────────────────────────────────────────────────

  {
    level: TierLevel.TIER_0,
    name: 'Tier 0 - Starter',
    description: 'Basic unverified access',
    account_type: TierAccountType.INDIVIDUAL,
    limits: limitsOf('tier_0'),
    requirements: [
      { label: 'BVN/NIN' },
      { label: 'Date of Birth' }
    ],
  },
  {
    level: TierLevel.TIER_1,
    name: 'Tier 1 - Essential',
    description: 'Basic access (Identity Verified)',
    account_type: TierAccountType.INDIVIDUAL,
    limits: limitsOf('tier_1'),
    requirements: [
      { label: 'BVN/NIN' },
      { label: 'Phone Number' },
      { label: 'Date of Birth' },
      { label: 'Home Address.' },
    ],
  },
  {
    level: TierLevel.TIER_2,
    name: 'Tier 2 - Active',
    description: 'Verified access (Government ID + Proof of address)',
    account_type: TierAccountType.INDIVIDUAL,
    limits: limitsOf('tier_2'),
    requirements: [
      { label: "Valid Govt ID (International Passport, Voter's Card, or Driver's License)" },
      { label: 'Proof of address (utility bill, PHCN bill, statement of account with house address etc.)' },
    ],
  },
  {
    level: TierLevel.TIER_3,
    name: 'Tier 3 - Global Trader',
    description: 'Global Trader — high-value individual access',
    account_type: TierAccountType.INDIVIDUAL,
    limits: limitsOf('tier_3'),
    requirements: [
      { label: 'Facial Verification/Photo' },
      { label: 'Social media profile' },
    ],
  },

  // ─── Business Tiers ──────────────────────────────────────────────────────────

  {
    level: TierLevel.BUSINESS_1,
    name: 'Business — Level 1 (Starter)',
    description: 'Entry-level business account',
    account_type: TierAccountType.BUSINESS,
    limits: limitsOf('business_1'),
    requirements: [
      { label: 'Business Information' },
      { label: 'Valid ID (Passport, National ID, Drivers License etc.)' },
      { label: 'BVN' },
      { label: 'Proof of Address (utility or tenancy agreement not older than 2 months)' },
    ],
  },
  {
    level: TierLevel.BUSINESS_2,
    name: 'Business — Level 2 (Professional)',
    description: 'Professional business account',
    account_type: TierAccountType.BUSINESS,
    limits: limitsOf('business_2'),
    requirements: [
      { label: 'All Level 1 requirements' },
      { label: 'Business Registration Document' },
      { label: 'TIN (Tax Identification Number)' },
      { label: 'Two recent passport photographs of account holder' },
    ],
  },
  {
    level: TierLevel.BUSINESS_3,
    name: 'Business — Level 3 (Enterprise)',
    description: 'Enterprise business account with highest limits',
    account_type: TierAccountType.BUSINESS,
    limits: limitsOf('business_3'),
    requirements: [
      { label: 'All Level 1 & 2 requirements' },
      { label: 'CAC Certificate' },
      { label: 'Memorandum & Articles of Association (MEMART)' },
      { label: 'Board Resolution authorizing account opening' },
      { label: "Directors' IDs and BVNs" },
      { label: 'Reference Letter from a reputable individual or organization' },
    ],
  },
];
