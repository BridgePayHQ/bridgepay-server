import { TierLevel } from '../schemas/tier.schema';

export const DEFAULT_TIERS = [
  {
    level: TierLevel.TIER_0,
    name: 'Tier 0',
    description: 'Basic unverified access',
    limits: {
      daily_limit: 500000,           // 5k NGN
      monthly_limit: 2000000,        // 20k NGN
      max_balance: 1000000,          // 10k NGN
      single_limit: 50000,           // 500 NGN
      card_single_limit_usd: 0,      // No card access
      card_balance_limit_usd: 0,
    },
    requirements: [{ label: 'Basic Registration' }],
  },
  {
    level: TierLevel.TIER_1,
    name: 'Tier 1',
    description: 'Standard access (Identity Verified)',
    limits: {
      daily_limit: 5000000,          // 50k NGN (Matches Transaction Limit in mockup)
      monthly_limit: 30000000,       // 300k NGN
      max_balance: 30000000,         // 300k NGN (Matches Account Limit in mockup)
      single_limit: 5000000,         // 50k NGN
      card_single_limit_usd: 10000,  // $10,000
      card_balance_limit_usd: 100000, // $100,000
    },
    requirements: [
      { label: 'BVN or NIN' },
      { label: 'Phone Number' },
      { label: 'Date of birth' },
      { label: 'Home Address' },
    ],
  },
  {
    level: TierLevel.TIER_2,
    name: 'Tier 2',
    description: 'Enhanced access (ID + Utility Bill)',
    limits: {
      daily_limit: 2000000000,       // 20M NGN (Matches Transaction Limit in mockup)
      monthly_limit: 10000000000,    // 100M NGN
      max_balance: 99999999999,      // Unlimited
      single_limit: 2000000000,      // 20M NGN
      card_single_limit_usd: 10000,  // $10,000
      card_balance_limit_usd: 100000, // $100,000
    },
    requirements: [
      { label: 'BVN and NIN' },
      { label: 'Upload ID and the Number (Passport, NIN, Voter\'s Card or Drivers License)' },
      { label: 'Proof of Address (PHCN Bill etc.)' },
      { label: 'Photo' },
    ],
  },
  {
    level: TierLevel.TIER_3,
    name: 'Tier 3',
    description: 'Premium individual access',
    limits: {
      daily_limit: 5000000,           // 50k NGN
      monthly_limit: 30000000,        // 300k NGN
      max_balance: 30000000,          // 300k NGN
      single_limit: 5000000,          // 50k NGN
      card_single_limit_usd: 10000,
      card_balance_limit_usd: 100000,
    },
    requirements: [
      { label: 'BVN or NIN' },
      { label: 'Phone Number' },
      { label: 'Date of birth' },
      { label: 'Home Address' },
    ],
  },
  {
    level: TierLevel.BUSINESS,
    name: 'Business',
    description: 'Business account with highest limits',
    limits: {
      daily_limit: 99999999999,
      monthly_limit: 99999999999,
      max_balance: 99999999999,       // Unlimited
      single_limit: 10000000000,      // 100M NGN
      card_single_limit_usd: 10000,
      card_balance_limit_usd: 100000,
    },
    requirements: [
      { label: 'CAC Certificate' },
      { label: 'Memorandum & Articles' },
      { label: "Director's IDs" },
    ],
  },
];
