/**
 * The business profile against a real (in-memory) MongoDB: saving fields,
 * sector rules, cleaning links and numbers, branches checked against the
 * place lists, completeness, and who may edit.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import {
  Merchant,
  MerchantSchema,
  OrganisationType,
} from './schemas/merchant.schema';
import { MerchantRole } from './schemas/merchant-user.schema';
import {
  MerchantProfileService,
  normaliseHandle,
  normaliseWebsite,
  normaliseWhatsapp,
  profileCompletion,
} from './services/merchant-profile.service';
import { MerchantsService } from './services/merchants.service';

jest.setTimeout(60_000);

describe('MerchantProfileService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantProfileService;
  let merchants: Model<Merchant>;
  let merchantId: string;
  let role = MerchantRole.OWNER;

  const lagos = {
    state: 'Lagos',
    lga: 'Ikeja',
    city: 'Ikeja',
    street: '9 Allen Avenue',
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_profile_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
        ]),
      ],
      providers: [
        MerchantProfileService,
        {
          provide: MerchantsService,
          useFactory: (model: Model<Merchant>) => ({
            getContext: async () => ({
              staff: { role },
              merchant: await model.findById(merchantId),
            }),
          }),
          inject: [getModelToken(Merchant.name)],
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantProfileService);
    merchants = moduleRef.get(getModelToken(Merchant.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    role = MerchantRole.OWNER;
    await merchants.deleteMany({});
    const { insertedId } = await merchants.collection.insertOne({
      name: 'Lekki Bakes Ltd',
      type: OrganisationType.BUSINESS,
      type_detail: 'Bakery',
      registration_number: `RC${Math.floor(Math.random() * 1e7)}`,
      address: { ...lagos, country: 'Nigeria', state_code: 'NG-LA' },
      email: 'hi@lekkibakes.com',
      phone: { phone_country_code: '+234', phone_number: '8012345678' },
      status: 'ACTIVE',
      owner_id: new Types.ObjectId().toString(),
      created_at: new Date(),
    });
    merchantId = insertedId.toString();
  });

  it('starts empty, with this type’s lists to choose from', async () => {
    const view = await service.get('s1');
    expect(view.profile.completion).toMatchObject({
      complete: false,
      done: 0,
      total: 6,
    });
    expect(view.profile.head_office.street).toBe('9 Allen Avenue');
    expect(view.options.volume_label).toBe('Monthly sales');
    expect(view.options.sectors.map((s) => s.code)).toContain('food');
    expect(view.options.sectors.map((s) => s.code)).not.toContain('religious');
    expect(view.can_edit).toBe(true);
  });

  it('saves the profile, cleans links and numbers, and marks it complete', async () => {
    const view = await service.update('s1', {
      description: 'We bake bread and cakes and supply supermarkets in Lekki.',
      sector: 'food',
      sub_sector: 'food.bakery',
      founded_year: 2015,
      staff_band: '11_50',
      monthly_volume_band: '2m_10m',
      website: 'LekkiBakes.com/',
      instagram: 'https://www.instagram.com/lekkibakes/',
      x: '@lekki_bakes',
      whatsapp: '0801 234 5678',
    });
    expect(view.profile).toMatchObject({
      sector_label: 'Food & hospitality',
      sub_sector_label: 'Bakery & confectionery',
      staff_band_label: '11 – 50',
      monthly_volume_band_label: '₦2 million – ₦10 million',
      website: 'https://lekkibakes.com',
      instagram: 'lekkibakes',
      x: 'lekki_bakes',
      whatsapp: '+2348012345678',
    });
    expect(view.profile.completion.complete).toBe(true);
    const stored = await merchants.findById(merchantId).lean();
    expect(stored?.profile?.completed_at).toBeInstanceOf(Date);
  });

  it('only accepts a sector from this type’s list, and a category under it', async () => {
    await expect(service.update('s1', { sector: 'religious' })).rejects.toThrow(
      /sector from the list/,
    );
    await expect(
      service.update('s1', { sector: 'food', sub_sector: 'retail.fashion' }),
    ).rejects.toThrow(/category under Food/);
  });

  it('a category implies its sector; changing the sector drops the old category', async () => {
    let view = await service.update('s1', { sub_sector: 'retail.fashion' });
    expect(view.profile.sector).toBe('retail');
    view = await service.update('s1', { sector: 'food' });
    expect(view.profile.sub_sector).toBeNull();
  });

  it('null clears a field', async () => {
    await service.update('s1', { website: 'lekkibakes.com' });
    const view = await service.update('s1', { website: null });
    expect(view.profile.website).toBeNull();
  });

  it('adds, changes and removes branches checked against the place lists', async () => {
    let view = await service.addBranch('s1', {
      name: 'Ikeja branch',
      address: lagos,
    });
    expect(view.profile.branches).toHaveLength(1);
    const [branch] = view.profile.branches;
    expect(branch.address.state_code).toBeTruthy();

    view = await service.updateBranch('s1', branch.id, {
      name: 'Ikeja shop',
      address: lagos,
    });
    expect(view.profile.branches[0].name).toBe('Ikeja shop');

    await expect(
      service.addBranch('s1', {
        name: 'Nowhere',
        address: { ...lagos, state: 'Atlantis' },
      }),
    ).rejects.toThrow(/from the list/);

    view = await service.removeBranch('s1', branch.id);
    expect(view.profile.branches).toHaveLength(0);
    await expect(service.removeBranch('s1', branch.id)).rejects.toThrow(
      /Branch not found/,
    );
  });

  it('only the Super Admin and admins edit; everyone can see it', async () => {
    role = MerchantRole.TREASURER;
    const view = await service.get('s1');
    expect(view.can_edit).toBe(false);
    await expect(
      service.update('s1', { staff_band: 'just_me' }),
    ).rejects.toThrow(/Only the Super Admin or an admin/);
    role = MerchantRole.ADMIN;
    await expect(
      service.update('s1', { staff_band: 'just_me' }),
    ).resolves.toBeTruthy();
  });

  it('a non-profit gets its own sectors and "Monthly donations"', async () => {
    await merchants.updateOne(
      { _id: merchantId },
      { $set: { type: OrganisationType.NON_PROFIT } },
    );
    const view = await service.update('s1', {
      sector: 'religious',
      sub_sector: 'religious.church',
    });
    expect(view.options.volume_label).toBe('Monthly donations');
    expect(view.profile.sub_sector_label).toBe('Church');
  });
});

describe('profile normalisers', () => {
  it('websites', () => {
    expect(normaliseWebsite('example.com')).toBe('https://example.com');
    expect(normaliseWebsite('http://Example.com/shop/')).toBe(
      'http://example.com/shop',
    );
    expect(() => normaliseWebsite('javascript:alert(1)')).toThrow();
    expect(() => normaliseWebsite('not a site')).toThrow();
  });

  it('handles', () => {
    const ig = ['instagram.com'];
    expect(normaliseHandle('@shop.ng', 'instagram', ig)).toBe('shop.ng');
    expect(
      normaliseHandle('instagram.com/shop.ng?igsh=1', 'instagram', ig),
    ).toBe('shop.ng');
    expect(() =>
      normaliseHandle('https://evil.com/shop', 'instagram', ig),
    ).toThrow();
    expect(() => normaliseHandle('two words', 'instagram', ig)).toThrow();
  });

  it('WhatsApp numbers', () => {
    expect(normaliseWhatsapp('08012345678')).toBe('+2348012345678');
    expect(normaliseWhatsapp('2349012345678')).toBe('+2349012345678');
    expect(normaliseWhatsapp('+44 7700 900123')).toBe('+447700900123');
    expect(() => normaliseWhatsapp('12345')).toThrow();
  });

  it('completion counts only the required fields', () => {
    expect(profileCompletion(null).missing.map((m) => m.field)).toEqual([
      'description',
      'sector',
      'sub_sector',
      'founded_year',
      'staff_band',
      'monthly_volume_band',
    ]);
  });
});
