import { OrganisationType } from './schemas/merchant.schema';

/**
 * The fixed lists behind an organisation's business profile: sector and
 * sub-category, staff size and monthly volume. Fixed, so operations can
 * group and filter organisations (compliance, deals, investment); the
 * description and "Other" carry anything the lists miss. Both apps read
 * these from GET /merchant/profile, never their own copy.
 */

export interface SectorOption {
  code: string;
  label: string;
  sub_sectors: { code: string; label: string }[];
}

const sector = (
  code: string,
  label: string,
  subs: [string, string][],
): SectorOption => ({
  code,
  label,
  sub_sectors: [
    ...subs.map(([c, l]) => ({ code: `${code}.${c}`, label: l })),
    { code: `${code}.other`, label: 'Other' },
  ],
});

const BUSINESS_SECTORS: SectorOption[] = [
  sector('retail', 'Retail & trade', [
    ['grocery', 'Supermarket & groceries'],
    ['fashion', 'Fashion & clothing'],
    ['electronics', 'Phones & electronics'],
    ['building', 'Building materials'],
    ['general', 'General merchandise'],
    ['wholesale', 'Wholesale & distribution'],
  ]),
  sector('food', 'Food & hospitality', [
    ['restaurant', 'Restaurant & fast food'],
    ['catering', 'Catering'],
    ['bakery', 'Bakery & confectionery'],
    ['bar', 'Bar & lounge'],
    ['hotel', 'Hotel & short-let'],
  ]),
  sector('agriculture', 'Agriculture', [
    ['crops', 'Crop farming'],
    ['livestock', 'Livestock & poultry'],
    ['fisheries', 'Fisheries'],
    ['processing', 'Agro-processing'],
    ['inputs', 'Seeds, feed & agro-inputs'],
  ]),
  sector('manufacturing', 'Manufacturing', [
    ['food', 'Food & drinks'],
    ['textiles', 'Textiles & garments'],
    ['packaging', 'Plastics & packaging'],
    ['furniture', 'Furniture & wood'],
    ['cosmetics', 'Cosmetics & toiletries'],
  ]),
  sector('construction', 'Construction & real estate', [
    ['construction', 'Building & construction'],
    ['agency', 'Real estate agency'],
    ['property', 'Property management'],
    ['design', 'Architecture & engineering'],
  ]),
  sector('transport', 'Transport & logistics', [
    ['haulage', 'Haulage & trucking'],
    ['delivery', 'Delivery & courier'],
    ['fleet', 'Ride-hailing & fleet'],
    ['freight', 'Freight & clearing'],
  ]),
  sector('technology', 'Technology', [
    ['software', 'Software & apps'],
    ['it', 'IT services'],
    ['telecoms', 'Telecoms & internet'],
    ['hardware', 'Hardware & repairs'],
  ]),
  sector('professional', 'Professional services', [
    ['legal', 'Legal'],
    ['accounting', 'Accounting & audit'],
    ['consulting', 'Consulting'],
    ['marketing', 'Marketing & media'],
    ['recruitment', 'Recruitment & HR'],
  ]),
  sector('health', 'Health', [
    ['clinic', 'Hospital & clinic'],
    ['pharmacy', 'Pharmacy'],
    ['laboratory', 'Laboratory & diagnostics'],
    ['wellness', 'Wellness & fitness'],
  ]),
  sector('education', 'Education', [
    ['school', 'Nursery, primary & secondary school'],
    ['tertiary', 'Tertiary institution'],
    ['training', 'Training & vocational'],
    ['tutoring', 'Tutoring & lessons'],
  ]),
  sector('finance', 'Financial services', [
    ['cooperative', 'Cooperative & thrift'],
    ['lending', 'Microfinance & lending'],
    ['insurance', 'Insurance agency'],
    ['agency_banking', 'POS & agency banking'],
    ['fx', 'Bureau de change'],
  ]),
  sector('beauty', 'Beauty & personal care', [
    ['salon', 'Salon & barbing'],
    ['spa', 'Spa'],
    ['products', 'Beauty products'],
  ]),
  sector('events', 'Arts, events & entertainment', [
    ['events', 'Event planning'],
    ['music_film', 'Music & film'],
    ['photography', 'Photography'],
    ['sports', 'Sports & recreation'],
  ]),
  sector('energy', 'Energy & utilities', [
    ['fuel', 'Fuel station'],
    ['gas', 'Cooking gas'],
    ['solar', 'Solar & power'],
    ['water', 'Water'],
  ]),
  sector('other_business', 'Other business', []),
];

const NON_PROFIT_SECTORS: SectorOption[] = [
  sector('religious', 'Religious organisation', [
    ['church', 'Church'],
    ['mosque', 'Mosque'],
    ['ministry', 'Ministry & fellowship'],
  ]),
  sector('charity', 'Charity & welfare', [
    ['orphanage', 'Orphanage & child care'],
    ['food', 'Food bank & feeding'],
    ['disability', 'Disability support'],
    ['elderly', 'Elderly care'],
    ['relief', 'Relief & emergencies'],
  ]),
  sector('development', 'Development NGO', [
    ['health', 'Health'],
    ['education', 'Education'],
    ['women_youth', 'Women & youth'],
    ['environment', 'Environment'],
    ['rights', 'Human rights & justice'],
    ['community', 'Community development'],
  ]),
  sector('association', 'Association & club', [
    ['professional', 'Professional body'],
    ['alumni', 'Alumni association'],
    ['trade', 'Trade association'],
    ['community', 'Town or community union'],
    ['cooperative', 'Cooperative society'],
  ]),
  sector('education_np', 'Education (non-profit)', [
    ['school', 'School'],
    ['scholarship', 'Scholarship fund'],
  ]),
  sector('foundation', 'Foundation', [
    ['family', 'Family foundation'],
    ['corporate', 'Corporate foundation'],
  ]),
  sector('other_non_profit', 'Other non-profit', []),
];

export const SECTORS: Record<OrganisationType, SectorOption[]> = {
  [OrganisationType.BUSINESS]: BUSINESS_SECTORS,
  [OrganisationType.NON_PROFIT]: NON_PROFIT_SECTORS,
};

/** Every sector, either type: admin filters and older records. */
export const ALL_SECTORS: SectorOption[] = [
  ...BUSINESS_SECTORS,
  ...NON_PROFIT_SECTORS,
];

export const STAFF_BANDS = [
  { code: 'just_me', label: 'Just me' },
  { code: '2_10', label: '2 – 10' },
  { code: '11_50', label: '11 – 50' },
  { code: '51_200', label: '51 – 200' },
  { code: '201_plus', label: 'More than 200' },
] as const;

/** Money coming in each month: sales for a business, giving for a non-profit. */
export const VOLUME_BANDS = [
  { code: 'under_500k', label: 'Under ₦500,000' },
  { code: '500k_2m', label: '₦500,000 – ₦2 million' },
  { code: '2m_10m', label: '₦2 million – ₦10 million' },
  { code: '10m_50m', label: '₦10 million – ₦50 million' },
  { code: '50m_plus', label: 'More than ₦50 million' },
] as const;

export type StaffBand = (typeof STAFF_BANDS)[number]['code'];
export type VolumeBand = (typeof VOLUME_BANDS)[number]['code'];

export const STAFF_BAND_CODES = STAFF_BANDS.map((b) => b.code);
export const VOLUME_BAND_CODES = VOLUME_BANDS.map((b) => b.code);

export const VOLUME_LABEL: Record<OrganisationType, string> = {
  [OrganisationType.BUSINESS]: 'Monthly sales',
  [OrganisationType.NON_PROFIT]: 'Monthly donations',
};

export const sectorFor = (code: string | null | undefined) =>
  code ? ALL_SECTORS.find((s) => s.code === code) : undefined;

export const subSectorFor = (code: string | null | undefined) => {
  if (!code) return undefined;
  const parent = sectorFor(code.split('.')[0]);
  return parent?.sub_sectors.find((s) => s.code === code);
};

export const staffBandLabel = (code: string | null | undefined) =>
  STAFF_BANDS.find((b) => b.code === code)?.label ?? null;

export const volumeBandLabel = (code: string | null | undefined) =>
  VOLUME_BANDS.find((b) => b.code === code)?.label ?? null;
