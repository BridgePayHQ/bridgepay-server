import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { MerchantOrganisationDto } from './merchant-registration.dto';
import {
  ORGANISATION_TYPE_OPTIONS,
  OrganisationType,
} from '../schemas/merchant.schema';

const organisation = (overrides: Record<string, unknown> = {}) => ({
  name: 'Grace Chapel Lagos',
  type: 'non_profit',
  type_detail: 'Church',
  registration_number: 'RC123456',
  address: {
    state: 'Lagos',
    lga: 'Ikeja',
    city: 'Ikeja',
    street: '9 Allen Avenue',
  },
  ...overrides,
});

async function check(overrides: Record<string, unknown> = {}) {
  const dto = plainToInstance(MerchantOrganisationDto, organisation(overrides));
  const errors = await validate(dto);
  return { dto, fields: errors.map((e) => e.property) };
}

describe('MerchantOrganisationDto', () => {
  it('accepts both organisation types with a detail', async () => {
    expect((await check()).fields).toEqual([]);
    expect(
      (await check({ type: 'business', type_detail: 'Retail shop' })).fields,
    ).toEqual([]);
  });

  it('rejects the old type list', async () => {
    for (const legacy of ['church', 'mosque', 'ngo', 'school', 'other']) {
      expect((await check({ type: legacy })).fields).toEqual(['type']);
    }
  });

  it('requires the detail', async () => {
    expect((await check({ type_detail: undefined })).fields).toEqual([
      'type_detail',
    ]);
    expect((await check({ type_detail: '   ' })).fields).toEqual([
      'type_detail',
    ]);
    expect((await check({ type_detail: 'x'.repeat(61) })).fields).toEqual([
      'type_detail',
    ]);
  });

  it('trims the detail and collapses inner spaces', async () => {
    const { dto, fields } = await check({ type_detail: '  Retail   shop ' });
    expect(fields).toEqual([]);
    expect(dto.type_detail).toBe('Retail shop');
  });
});

describe('ORGANISATION_TYPE_OPTIONS', () => {
  it('offers exactly the two types, each with a label and an example', () => {
    expect(ORGANISATION_TYPE_OPTIONS).toEqual([
      {
        value: OrganisationType.BUSINESS,
        label: 'Profit / Business',
        detail_placeholder: expect.stringContaining('Retail') as string,
      },
      {
        value: OrganisationType.NON_PROFIT,
        label: 'Non-profit / Religious organisation',
        detail_placeholder: expect.stringContaining('Church') as string,
      },
    ]);
  });
});
