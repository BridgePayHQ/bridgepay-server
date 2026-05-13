import { TierLevel } from '../schemas/tier.schema';

export const DEFAULT_TIERS = [
  {
    level: TierLevel.TIER_0,
    name: 'Tier 0',
    description: 'Basic unverified access',
    limits: {
      daily_limit: 500000,           // ₦5k
      weekly_limit: 500000,          // ₦5k (0 = unlimited)
      monthly_limit: 2000000,        // ₦20k
      max_balance: 1000000,          // ₦10k
      single_limit: 50000,           // ₦500
      card_single_limit_usd: 0,
      card_balance_limit_usd: 0,
    },
    requirements: [{ label: 'Basic Registration' }],
  },
  {
    level: TierLevel.TIER_1,
    name: 'Tier 1',
    description: 'Standard access (Identity Verified)',
    limits: {
      daily_limit: 5000000,          // ₦50k
      weekly_limit: 10000000,        // ₦100k
      monthly_limit: 30000000,       // ₦300k
      max_balance: 30000000,         // ₦300k
      single_limit: 5000000,         // ₦50k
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
    level: TierLevel.TIER_2,
    name: 'Tier 2',
    description: 'Enhanced access (ID + Utility Bill)',
    limits: {
      daily_limit: 2000000000,       // ₦20M
      weekly_limit: 50000000,        // ₦500k
      monthly_limit: 10000000000,    // ₦100M
      max_balance: 99999999999,
      single_limit: 2000000000,      // ₦20M
      card_single_limit_usd: 10000,
      card_balance_limit_usd: 100000,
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
      daily_limit: 99999999999,
      weekly_limit: 0,               // 0 = unlimited
      monthly_limit: 99999999999,
      max_balance: 99999999999,
      single_limit: 99999999999,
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
      weekly_limit: 0,               // 0 = unlimited
      monthly_limit: 99999999999,
      max_balance: 99999999999,
      single_limit: 10000000000,     // ₦100M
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
