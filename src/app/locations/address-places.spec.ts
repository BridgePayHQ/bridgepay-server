import {
  countryForForm,
  findCountry,
  formatAddress,
  resolveAddress,
  tidyName,
} from './address-places';
import { PLACES } from './places.data';

describe('Place lists', () => {
  it('has Nigeria’s 36 states and the FCT, with the official 774 LGAs', () => {
    const ng = findCountry('NG')!;
    expect(ng.states).toHaveLength(37);
    expect(ng.states.reduce((n, s) => n + (s.lgas?.length ?? 0), 0)).toBe(774);
    const lagos = ng.states.find((s) => s.code === 'NG-LA')!;
    expect(lagos.lgas).toHaveLength(20);
    // Lagos's 37 LCDAs, plus each LGA itself.
    const lcdas = lagos.lgas!.reduce((n, l) => n + (l.cities?.length ?? 0) - 1, 0);
    expect(lcdas).toBe(37);
  });

  it('has unique codes everywhere', () => {
    const codes = PLACES.flatMap((c) => [
      c.code,
      ...c.states.flatMap((s) => [
        s.code,
        ...(s.lgas ?? []).flatMap((l) => [l.code, ...(l.cities ?? []).map((x) => x.code)]),
      ]),
    ]);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('serves the form lists without the matching-only aliases', () => {
    const form = JSON.stringify(countryForForm(findCountry('NG')!));
    expect(form).not.toContain('aliases');
  });
});

describe('resolveAddress', () => {
  it('builds the example address from codes', () => {
    const { address, errors } = resolveAddress(
      {
        country_code: 'NG',
        state_code: 'NG-LA',
        lga_code: 'NG-LA-ALIMOSHO',
        city_code: 'NG-LA-ALIMOSHO-EGBE-IDIMU',
        street: ' 9,  Gafaru Banire street ',
      },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address).toMatchObject({
      street: '9, Gafaru Banire street',
      city: 'Egbe/Idimu',
      lga: 'Alimosho',
      state: 'Lagos',
      country: 'Nigeria',
      state_code: 'NG-LA',
      lga_code: 'NG-LA-ALIMOSHO',
      city_code: 'NG-LA-ALIMOSHO-EGBE-IDIMU',
      needs_confirmation: false,
    });
    expect(formatAddress(address)).toBe(
      '9, Gafaru Banire street, Egbe/Idimu, Alimosho, Lagos, Nigeria',
    );
  });

  it('matches names however they were typed (older apps and records)', () => {
    const { address, errors } = resolveAddress(
      { state: 'LAGOS STATE', lga: 'alimosho lga', city: 'Egbeda-Idimu', street: '9 Gafaru Banire' },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address.state_code).toBe('NG-LA');
    expect(address.lga_code).toBe('NG-LA-ALIMOSHO');
    expect(address.city_code).toBe('NG-LA-ALIMOSHO-EGBE-IDIMU');
    expect(address.country_code).toBe('NG'); // Nigeria when none is given
  });

  it('keeps a city typed with "Other" even when it is an alias of a listed one', () => {
    const { address, errors } = resolveAddress(
      {
        country_code: 'NG',
        state_code: 'NG-LA',
        lga_code: 'NG-LA-ALIMOSHO',
        city: 'Egbeda',
        street: '9 Gafaru Banire street',
      },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address.city).toBe('Egbeda');
    expect(address.city_code).toBeNull();
    expect(address.lga_code).toBe('NG-LA-ALIMOSHO');
  });

  it('knows Abuja as the FCT and other common spellings', () => {
    const abuja = resolveAddress({ state: 'Abuja', lga: 'AMAC', city: 'Wuse', street: '1 Aminu Kano Crescent' }, { strict: true });
    expect(abuja.errors).toEqual({});
    expect(abuja.address.state).toBe('Federal Capital Territory');
    expect(abuja.address.lga).toBe('Abuja Municipal Area Council');
    const somolu = resolveAddress({ state: 'Lagos', lga: 'Somolu', city: 'Bariga', street: '2 Ilaje Road' }, { strict: true });
    expect(somolu.address.lga).toBe('Shomolu');
  });

  it('keeps a typed city where there is no list, tidied', () => {
    const { address, errors } = resolveAddress(
      { state_code: 'NG-OY', lga_code: 'NG-OY-IBADAN-NORTH', city: '  bodija ', street: '4 Awolowo Avenue' },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address.city).toBe('Bodija');
    expect(address.city_code).toBeNull();
  });

  it('allows "Other" in Lagos: a typed area not in the list', () => {
    const { address, errors } = resolveAddress(
      { state_code: 'NG-LA', lga_code: 'NG-LA-ALIMOSHO', city: 'Akowonjo', street: '3 Shasha Road' },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address.city).toBe('Akowonjo');
    expect(address.city_code).toBeNull();
  });

  it('needs a state and LGA from the lists when saving the form', () => {
    const { errors } = resolveAddress(
      { state: 'Lagoss', lga: 'Nowhere', city: 'X', street: '1 A Street' },
      { strict: true },
    );
    expect(errors.state).toMatch(/state from the list/);
    const lga = resolveAddress(
      { state_code: 'NG-LA', lga: 'Ibadan North', city: 'X', street: '1 A Street' },
      { strict: true },
    );
    expect(lga.errors.lga).toMatch(/LGA from the list/);
  });

  it('types the district outside Nigeria, with the country’s own words', () => {
    const { address, errors } = resolveAddress(
      { country_code: 'GH', state: 'Greater Accra', lga: 'accra metropolitan', city: 'Osu', street: '5 Oxford Street' },
      { strict: true },
    );
    expect(errors).toEqual({});
    expect(address.state_code).toBe('GH-AA');
    expect(address.lga).toBe('Accra Metropolitan');
    expect(address.lga_code).toBeNull();
    const missing = resolveAddress({ country_code: 'KE', state: 'Nairobi City', street: '1 Moi Avenue' }, { strict: true });
    expect(missing.errors.lga).toBe('Enter your Sub-county.');
  });

  it('flags what it cannot match instead of failing, for older records', () => {
    const { address, errors } = resolveAddress(
      { state: 'lagos', lga: 'ikorodu', city: 'ikorodu', street: '' },
      { strict: false },
    );
    expect(errors).toEqual({});
    expect(address.state).toBe('Lagos');
    expect(address.lga_code).toBe('NG-LA-IKORODU');
    expect(address.city_code).toBe('NG-LA-IKORODU-IKORODU');
    expect(address.needs_confirmation).toBe(true); // no street
  });
});

describe('formatAddress', () => {
  it('says a city named like its LGA once, and skips empty parts', () => {
    expect(
      formatAddress({ street: '12 Obafemi Awolowo Way', city: 'Ikeja', lga: 'Ikeja', state: 'Lagos', country: 'Nigeria' }),
    ).toBe('12 Obafemi Awolowo Way, Ikeja, Lagos, Nigeria');
    expect(formatAddress({ street: '', city: '', lga: 'Ikeja', state: 'Lagos', country: 'Nigeria' })).toBe(
      'Ikeja, Lagos, Nigeria',
    );
  });
});

describe('tidyName', () => {
  it('title-cases names typed all in one case and keeps mixed case', () => {
    expect(tidyName('egbe-idimu')).toBe('Egbe-Idimu');
    expect(tidyName('OKE ODO')).toBe('Oke Odo');
    expect(tidyName('McPherson')).toBe('McPherson');
  });
});
