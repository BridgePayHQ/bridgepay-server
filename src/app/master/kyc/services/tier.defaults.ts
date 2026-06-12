import { TierLevel, TierAccountType } from '../schemas/tier.schema';

export const DEFAULT_TIERS = [
  // ─── Individual Tiers ────────────────────────────────────────────────────────

  {
    level: TierLevel.TIER_0,
    name: 'Tier 0 - Starter',
    description: 'Basic unverified access',
    account_type: TierAccountType.INDIVIDUAL,
    limits: {
      daily_limit: 2000000,         // ₦20,000
      weekly_limit: 0,
      monthly_limit: 0,
      max_balance: 10000000,        // ₦100,000
      single_limit: 1000000,        // ₦10,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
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
    limits: {
      daily_limit: 20000000,        // ₦200,000
      weekly_limit: 0,
      monthly_limit: 0,
      max_balance: 30000000,        // ₦300,000
      single_limit: 5000000,        // ₦50,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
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
    description: 'Verified access (ID + Utility Bill + Facial Photo)',
    account_type: TierAccountType.INDIVIDUAL,
    limits: {
      daily_limit: 100000000,       // ₦1,000,000
      weekly_limit: 0,
      monthly_limit: 0,
      max_balance: 500000000,       // ₦5,000,000
      single_limit: 50000000,       // ₦500,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
    requirements: [
      { label: "Valid Govt ID (International Passport, Voter's Card, or Driver's License)" },
      { label: 'Proof of address (utility bill, PHCN bill, etc.)' },
      { label: 'Facial Verification/Photo' },
      { label: 'Social media profile' },
    ],
  },
  {
    level: TierLevel.TIER_3,
    name: 'Tier 3 - Global Trader',
    description: 'Global Trader — high-value individual access',
    account_type: TierAccountType.INDIVIDUAL,
    limits: {
      daily_limit: 2500000000,      // ₦25,000,000
      weekly_limit: 0,
      monthly_limit: 0,
      max_balance: 99999999999,     // Unlimited
      single_limit: 500000000,      // ₦5,000,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
    requirements: [
      { label: 'Enhanced Due Diligence' },
      { label: 'Proof of Funds' },
    ],
  },

  // ─── Business Tiers ──────────────────────────────────────────────────────────

  {
    level: TierLevel.BUSINESS_1,
    name: 'Business — Level 1 (Starter)',
    description: 'Entry-level business account',
    account_type: TierAccountType.BUSINESS,
    limits: {
      daily_limit: 50000000,        // ₦500,000
      weekly_limit: 0,
      monthly_limit: 500000000,     // ₦5,000,000
      max_balance: 99999999999,
      single_limit: 50000000,       // ₦500,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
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
    limits: {
      daily_limit: 1000000000,      // ₦10,000,000
      weekly_limit: 0,
      monthly_limit: 2000000000,    // ₦20,000,000
      max_balance: 99999999999,
      single_limit: 200000000,      // ₦2,000,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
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
    limits: {
      daily_limit: 10000000000,     // ₦100,000,000
      weekly_limit: 0,
      monthly_limit: 10000000000,   // ₦100,000,000
      max_balance: 99999999999,
      single_limit: 500000000,      // ₦5,000,000
      card_limit_per_day_usd: 0,
      card_limit_per_month_usd: 0,
      card_balance_limit_usd: 0,
    },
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
