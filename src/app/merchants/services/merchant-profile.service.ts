import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { resolveAddress } from '@app/locations/address-places';
import {
  Merchant,
  MerchantAddress,
  MerchantBranch,
  MerchantDocument,
  MerchantProfile,
  OrganisationType,
} from '../schemas/merchant.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import {
  MerchantBranchDto,
  UpdateMerchantProfileDto,
} from '../dtos/merchant-profile.dto';
import {
  SECTORS,
  STAFF_BANDS,
  VOLUME_BANDS,
  VOLUME_LABEL,
  sectorFor,
  staffBandLabel,
  subSectorFor,
  volumeBandLabel,
} from '../merchant-profile.catalogue';
import { MerchantsService } from './merchants.service';

export const MAX_BRANCHES = 50;

/** Who may change the profile: the same people who run the organisation's settings. */
const CAN_EDIT_PROFILE: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
];

/** What a profile needs before it counts as complete (the Home nudge goes away). */
const REQUIRED: { field: keyof MerchantProfile; label: string }[] = [
  { field: 'description', label: 'What you do' },
  { field: 'sector', label: 'Sector' },
  { field: 'sub_sector', label: 'Category' },
  { field: 'founded_year', label: 'Year started' },
  { field: 'staff_band', label: 'Number of staff' },
  { field: 'monthly_volume_band', label: 'Monthly volume' },
];

const EDITABLE: (keyof UpdateMerchantProfileDto)[] = [
  'description',
  'sector',
  'sub_sector',
  'founded_year',
  'staff_band',
  'monthly_volume_band',
  'website',
  'instagram',
  'facebook',
  'x',
  'whatsapp',
];

export function emptyProfile(): MerchantProfile {
  return {
    description: null,
    sector: null,
    sub_sector: null,
    founded_year: null,
    staff_band: null,
    monthly_volume_band: null,
    website: null,
    instagram: null,
    facebook: null,
    x: null,
    whatsapp: null,
    branches: [],
    updated_at: null,
    updated_by: null,
    completed_at: null,
  };
}

type MerchantLike = Pick<Merchant, 'type' | 'address'> & {
  profile?: MerchantProfile | null;
};

/** How far along the profile is; shared by the app and the admin. */
export function profileCompletion(profile: MerchantProfile | null | undefined) {
  const p = profile ?? emptyProfile();
  const missing = REQUIRED.filter(({ field }) => {
    const value = p[field];
    return value === null || value === undefined || value === '';
  });
  return {
    complete: missing.length === 0,
    done: REQUIRED.length - missing.length,
    total: REQUIRED.length,
    missing: missing.map(({ field, label }) => ({ field, label })),
  };
}

const placeView = (a: MerchantAddress) => ({
  street: a.street,
  city: a.city,
  lga: a.lga,
  state: a.state,
  country: a.country ?? 'Nigeria',
  country_code: a.country_code ?? null,
  state_code: a.state_code ?? null,
  lga_code: a.lga_code ?? null,
  city_code: a.city_code ?? null,
});

/** The profile with its labels, for the app and the admin dashboard. */
export function profileView(merchant: MerchantLike) {
  const p = { ...emptyProfile(), ...(merchant.profile ?? {}) };
  return {
    description: p.description,
    sector: p.sector,
    sector_label: sectorFor(p.sector)?.label ?? null,
    sub_sector: p.sub_sector,
    sub_sector_label: subSectorFor(p.sub_sector)?.label ?? null,
    founded_year: p.founded_year,
    staff_band: p.staff_band,
    staff_band_label: staffBandLabel(p.staff_band),
    monthly_volume_band: p.monthly_volume_band,
    monthly_volume_band_label: volumeBandLabel(p.monthly_volume_band),
    volume_label: VOLUME_LABEL[merchant.type] ?? 'Monthly volume',
    website: p.website,
    instagram: p.instagram,
    facebook: p.facebook,
    x: p.x,
    whatsapp: p.whatsapp,
    head_office: placeView(merchant.address),
    branches: (p.branches ?? []).map((b) => ({
      id: b.id,
      name: b.name,
      address: placeView(b),
    })),
    updated_at: p.updated_at ? new Date(p.updated_at).toISOString() : null,
    completed_at: p.completed_at
      ? new Date(p.completed_at).toISOString()
      : null,
    completion: profileCompletion(p),
  };
}

/**
 * Settings → Business profile: what the organisation does, where, and at
 * what size, so BridgePay can profile and group organisations for
 * compliance, opportunities, deals and investment. Everyone on the team can
 * see it; the Super Admin and admins change it.
 */
@Injectable()
export class MerchantProfileService {
  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly merchantsService: MerchantsService,
  ) {}

  async get(staffId: string) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    return this.view(merchant, CAN_EDIT_PROFILE.includes(staff.role));
  }

  async update(staffId: string, dto: UpdateMerchantProfileDto) {
    const { merchant } = await this.editContext(staffId);
    const current = { ...emptyProfile(), ...(merchant.profile ?? {}) };
    const next: MerchantProfile = { ...current };

    for (const key of EDITABLE) {
      if (dto[key] !== undefined) {
        (next as unknown as Record<string, unknown>)[key] = dto[key];
      }
    }

    this.checkSector(merchant.type, next, dto);
    next.website = normaliseWebsite(next.website);
    next.instagram = normaliseHandle(next.instagram, 'instagram', [
      'instagram.com',
    ]);
    next.facebook = normaliseHandle(next.facebook, 'facebook', [
      'facebook.com',
      'fb.com',
    ]);
    next.x = normaliseHandle(next.x, 'x', ['x.com', 'twitter.com']);
    next.whatsapp = normaliseWhatsapp(next.whatsapp);

    return this.save(merchant, next, staffId);
  }

  async addBranch(staffId: string, dto: MerchantBranchDto) {
    const { merchant } = await this.editContext(staffId);
    const current = { ...emptyProfile(), ...(merchant.profile ?? {}) };
    if (current.branches.length >= MAX_BRANCHES) {
      throw new ValidationException(
        `You can list up to ${MAX_BRANCHES} branches.`,
        { branches: [`At most ${MAX_BRANCHES} branches.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const branch: MerchantBranch = {
      id: new Types.ObjectId().toString(),
      name: dto.name,
      ...branchAddress(dto),
    };
    return this.save(
      merchant,
      { ...current, branches: [...current.branches, branch] },
      staffId,
    );
  }

  async updateBranch(
    staffId: string,
    branchId: string,
    dto: MerchantBranchDto,
  ) {
    const { merchant } = await this.editContext(staffId);
    const current = { ...emptyProfile(), ...(merchant.profile ?? {}) };
    if (!current.branches.some((b) => b.id === branchId)) {
      throw new NotFoundException('Branch not found');
    }
    const branches = current.branches.map((b) =>
      b.id === branchId
        ? { id: b.id, name: dto.name, ...branchAddress(dto) }
        : b,
    );
    return this.save(merchant, { ...current, branches }, staffId);
  }

  async removeBranch(staffId: string, branchId: string) {
    const { merchant } = await this.editContext(staffId);
    const current = { ...emptyProfile(), ...(merchant.profile ?? {}) };
    if (!current.branches.some((b) => b.id === branchId)) {
      throw new NotFoundException('Branch not found');
    }
    return this.save(
      merchant,
      {
        ...current,
        branches: current.branches.filter((b) => b.id !== branchId),
      },
      staffId,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async editContext(staffId: string) {
    const context = await this.merchantsService.getContext(staffId);
    if (!CAN_EDIT_PROFILE.includes(context.staff.role)) {
      throw new CustomException(
        'Only the Super Admin or an admin can change the business profile.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    return context;
  }

  private async save(
    merchant: MerchantDocument,
    next: MerchantProfile,
    staffId: string,
  ) {
    next.updated_at = new Date();
    next.updated_by = staffId;
    if (!next.completed_at && profileCompletion(next).complete) {
      next.completed_at = new Date();
    }
    const updated = await this.merchantModel.findByIdAndUpdate(
      merchant._id,
      { $set: { profile: next } },
      { new: true },
    );
    if (!updated) throw new NotFoundException('Organisation not found');
    return this.view(updated, true);
  }

  /**
   * The sub-category must sit under the sector, and the sector must be one
   * of this organisation type's. A sub-category alone implies its sector;
   * changing the sector drops a sub-category from another one.
   */
  private checkSector(
    type: OrganisationType,
    next: MerchantProfile,
    dto: UpdateMerchantProfileDto,
  ) {
    const allowed = SECTORS[type] ?? [];
    if (next.sub_sector && !next.sector) {
      next.sector = next.sub_sector.split('.')[0];
    }
    if (next.sector) {
      const sector = allowed.find((s) => s.code === next.sector);
      if (!sector) {
        throw new ValidationException(
          'Choose a sector from the list.',
          { sector: ['This sector is not in the list.'] },
          ErrorCodes.VALIDATION_ERROR,
        );
      }
      if (
        next.sub_sector &&
        !sector.sub_sectors.some((s) => s.code === next.sub_sector)
      ) {
        if (dto.sub_sector !== undefined) {
          throw new ValidationException(
            `Choose a category under ${sector.label}.`,
            { sub_sector: ['This category is not under the chosen sector.'] },
            ErrorCodes.VALIDATION_ERROR,
          );
        }
        next.sub_sector = null; // the sector changed; pick again
      }
    } else {
      next.sub_sector = null;
    }
  }

  private view(merchant: MerchantDocument, canEdit: boolean) {
    return {
      organisation: {
        name: merchant.name,
        type: merchant.type,
        type_detail: merchant.type_detail ?? null,
        registration_number: merchant.registration_number,
      },
      profile: profileView(merchant),
      can_edit: canEdit,
      options: {
        sectors: SECTORS[merchant.type] ?? [],
        staff_bands: STAFF_BANDS,
        volume_bands: VOLUME_BANDS,
        volume_label: VOLUME_LABEL[merchant.type] ?? 'Monthly volume',
        max_branches: MAX_BRANCHES,
      },
    };
  }
}

function branchAddress(dto: MerchantBranchDto): MerchantAddress {
  const { address, errors } = resolveAddress(dto.address, { strict: true });
  if (Object.keys(errors).length > 0) {
    throw new ValidationException(
      Object.values(errors)[0],
      Object.fromEntries(
        Object.entries(errors).map(([field, message]) => [
          `address.${field}`,
          [message],
        ]),
      ),
      ErrorCodes.VALIDATION_ERROR,
    );
  }
  return {
    street: address.street,
    city: address.city,
    lga: address.lga,
    state: address.state,
    country: address.country,
    country_code: address.country_code,
    state_code: address.state_code,
    lga_code: address.lga_code,
    city_code: address.city_code,
  };
}

/** "lekkibakes.com" → "https://lekkibakes.com". Only http(s) links. */
export function normaliseWebsite(raw: string | null): string | null {
  if (!raw) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw)
    ? raw
    : `https://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw invalid('website', 'Enter a website address, e.g. lekkibakes.com.');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(url.hostname)
  ) {
    throw invalid('website', 'Enter a website address, e.g. lekkibakes.com.');
  }
  const path = url.pathname === '/' ? '' : url.pathname.replace(/\/$/, '');
  return `${url.protocol}//${url.hostname.toLowerCase()}${path}${url.search}`;
}

/**
 * A handle from whatever was typed: "@name", "name" or a profile link on
 * one of the site's own domains. Stored without the @.
 */
export function normaliseHandle(
  raw: string | null,
  field: string,
  domains: string[],
): string | null {
  if (!raw) return null;
  let handle = raw.trim();
  const link = handle.match(
    /^(?:https?:\/\/)?(?:www\.|m\.|mobile\.)?([a-z0-9.-]+)\/([^/?#\s]+)/i,
  );
  if (link) {
    if (!domains.includes(link[1].toLowerCase())) {
      throw invalid(
        field,
        `Enter your ${label(field)} handle or profile link.`,
      );
    }
    handle = link[2];
  }
  handle = handle.replace(/^@/, '');
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(handle)) {
    throw invalid(field, `Enter your ${label(field)} handle or profile link.`);
  }
  return handle;
}

/** Nigerian numbers as typed locally become +234…; others need their +code. */
export function normaliseWhatsapp(raw: string | null): string | null {
  if (!raw) return null;
  const compact = raw.replace(/[\s()-]/g, '');
  let e164: string | null = null;
  if (/^0[789][01]\d{8}$/.test(compact)) e164 = `+234${compact.slice(1)}`;
  else if (/^234[789][01]\d{8}$/.test(compact)) e164 = `+${compact}`;
  else if (/^\+\d{10,15}$/.test(compact)) e164 = compact;
  if (!e164) {
    throw invalid('whatsapp', 'Enter a phone number, e.g. 08012345678.');
  }
  return e164;
}

const label = (field: string) =>
  field === 'x' ? 'X' : field.charAt(0).toUpperCase() + field.slice(1);

const invalid = (field: string, message: string) =>
  new ValidationException(
    message,
    { [field]: [message] },
    ErrorCodes.VALIDATION_ERROR,
  );
