import { PLACES } from './places.data';
import type { CountryPlaces, LgaPlace, Place, StatePlace } from './places.types';

/** Where everyone is unless they choose otherwise. */
export const DEFAULT_COUNTRY = 'NG';

/** An address as stored: names for people, codes for grouping and reports. */
export interface StructuredAddress {
  street: string;
  city: string;
  lga: string;
  state: string;
  country: string;
  postal_code: string;
  country_code: string | null;
  state_code: string | null;
  lga_code: string | null;
  /** Null when the city was typed (no list, or "Other"). */
  city_code: string | null;
  /**
   * True when part of it could not be matched to the lists (an address from
   * before, or from BVN records): the customer is asked to confirm it.
   */
  needs_confirmation: boolean;
}

/** What a form or an older record sends: codes, names, or both. */
export interface AddressInput {
  street?: string | null;
  city?: string | null;
  city_code?: string | null;
  lga?: string | null;
  lga_code?: string | null;
  state?: string | null;
  state_code?: string | null;
  country?: string | null;
  country_code?: string | null;
  postal_code?: string | null;
}

/** Words people add that don't change the place: "Lagos State", "Ikeja LGA". */
const NOISE =
  /\b(state|local government area|local government|lga|lcda|l\.g\.a|province|county|region|governorate)\b/g;

/** Compares names however they were typed: case, spaces, hyphens, "State". */
export function placeKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(NOISE, ' ')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Tidies a typed name: trimmed, single spaces, and Title Case when it was
 * typed all in lower or upper case ("ikorodu" → "Ikorodu"). Mixed case is
 * kept as typed ("McCarthy Street").
 */
export function tidyName(raw: string | null | undefined): string {
  const s = (raw ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return s;
  return s
    .toLowerCase()
    .replace(/(^|[\s\-/(])([a-z])/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase());
}

function find<T extends Place>(
  list: T[] | undefined,
  code?: string | null,
  name?: string | null,
): T | undefined {
  if (!list?.length) return undefined;
  if (code) {
    const byCode = list.find((p) => p.code === code.trim().toUpperCase());
    if (byCode) return byCode;
  }
  if (name) {
    const key = placeKey(name);
    if (!key) return undefined;
    return list.find(
      (p) =>
        placeKey(p.name) === key ||
        (p.aliases ?? []).some((a) => placeKey(a) === key),
    );
  }
  return undefined;
}

const COUNTRY_ALIASES: Record<string, string[]> = {
  NG: ['Nigeria', 'Nigerian', 'NGA', 'Naija'],
  GH: ['Ghana', 'GHA'],
  KE: ['Kenya', 'KEN'],
  EG: ['Egypt', 'EGY'],
};

export function findCountry(
  code?: string | null,
  name?: string | null,
): CountryPlaces | undefined {
  const c = code?.trim().toUpperCase();
  if (c) {
    const byCode = PLACES.find((p) => p.code === c);
    if (byCode) return byCode;
  }
  const key = name ? placeKey(name) : '';
  if (!key) return undefined;
  return PLACES.find(
    (p) =>
      placeKey(p.name) === key ||
      placeKey(p.code) === key ||
      (COUNTRY_ALIASES[p.code] ?? []).some((a) => placeKey(a) === key),
  );
}

export interface ResolveResult {
  address: StructuredAddress;
  /** Per field, in words a customer can act on; empty when it is complete. */
  errors: Record<string, string>;
}

/**
 * Turns what was sent into a stored address. Where BridgePay has a list
 * (countries, states, Nigeria's LGAs, Lagos's LCDAs) the value must be one
 * of it, matched by code or by name however it was typed; where there is
 * no list (cities outside Lagos, districts outside Nigeria) the typed name
 * is kept, tidied.
 *
 * `strict` (a customer saving the form): anything missing or not in a list
 * is an error. Not strict (BVN records, older addresses, registrations):
 * what can be matched is, the rest is kept as typed and the address is
 * flagged for the customer to confirm.
 */
export function resolveAddress(
  input: AddressInput,
  { strict }: { strict: boolean },
): ResolveResult {
  const errors: Record<string, string> = {};
  let unmatched = false;

  const noCountryGiven = !input.country_code?.trim() && !input.country?.trim();
  const country = noCountryGiven
    ? findCountry(DEFAULT_COUNTRY)
    : findCountry(input.country_code, input.country);
  if (!country) {
    if (strict) errors.country = 'Choose your country from the list.';
    unmatched = true;
  }
  const labels = country?.labels ?? { state: 'State', lga: 'LGA', city: 'City' };

  // State / region / county: always a list for the countries we serve.
  const state: StatePlace | undefined = country
    ? find(country.states, input.state_code, input.state)
    : undefined;
  const typedState = tidyName(input.state);
  if (!state) {
    if (strict) {
      errors.state = typedState
        ? `Choose your ${labels.state.toLowerCase()} from the list.`
        : `Choose your ${labels.state.toLowerCase()}.`;
    }
    unmatched = true;
  }

  // LGA / district: a list in Nigeria, typed elsewhere.
  const lgaList = state?.lgas;
  const lga: LgaPlace | undefined = find(lgaList, input.lga_code, input.lga);
  const typedLga = tidyName(input.lga);
  if (lgaList?.length && !lga) {
    if (strict) {
      errors.lga = typedLga
        ? `Choose your ${labels.lga} from the list.`
        : `Choose your ${labels.lga}.`;
    }
    unmatched = true;
  } else if (!lgaList?.length && !typedLga) {
    if (strict) errors.lga = `Enter your ${labels.lga}.`;
    unmatched = true;
  }

  // City / LCDA: a list for Lagos, typed elsewhere; "Other" is always allowed.
  // An app that sends codes and still sends a city with no code chose
  // "Other (type it)": the person rejected the list, so their words are
  // kept as typed instead of being matched back to a listed place by alias
  // ("Egbeda" is an alias of Egbe/Idimu, but someone in Egbeda who typed it
  // does not live in the Egbe/Idimu LCDA). Older apps send names only and
  // are still matched, aliases included.
  const sentCodes = Boolean(input.lga_code?.trim() || input.state_code?.trim());
  const typedOther = sentCodes && !input.city_code?.trim();
  const cityPlace = typedOther
    ? undefined
    : find(lga?.cities, input.city_code, input.city);
  const typedCity = tidyName(input.city);
  if (!cityPlace && !typedCity) {
    if (strict) errors.city = `Enter your ${labels.city.toLowerCase()}.`;
    unmatched = true;
  }

  const street = (input.street ?? '').replace(/\s+/g, ' ').trim();
  if (street.length < 3) {
    if (strict) errors.street = 'Enter your house number and street.';
    unmatched = true;
  }

  return {
    errors,
    address: {
      street,
      city: cityPlace?.name ?? typedCity,
      lga: lga?.name ?? typedLga,
      state: state?.name ?? typedState,
      country: country?.name ?? tidyName(input.country),
      postal_code: (input.postal_code ?? '').trim(),
      country_code: country?.code ?? null,
      state_code: state?.code ?? null,
      lga_code: lga?.code ?? null,
      city_code: cityPlace?.code ?? null,
      needs_confirmation: unmatched,
    },
  };
}

/**
 * One line, smallest part first, as people write it in our countries:
 * "9, Gafaru Banire street, Egbe/Idimu, Alimosho, Lagos, Nigeria". Empty
 * parts are left out, and a city named like its LGA is said once.
 */
export function formatAddress(
  a: Partial<Pick<StructuredAddress, 'street' | 'city' | 'lga' | 'state' | 'country'>> | null | undefined,
): string {
  if (!a) return '';
  const parts = [a.street, a.city, a.lga, a.state, a.country]
    .map((p) => (p ?? '').trim())
    .filter(Boolean);
  return parts
    .filter((p, i) => i === 0 || placeKey(p) !== placeKey(parts[i - 1]))
    .join(', ');
}

/** An address object as the apps receive it: as stored, plus `formatted`. */
export function withFormatted<T extends object | null | undefined>(
  address: T,
): T extends null | undefined ? null : T & { formatted: string } {
  if (!address) return null as never;
  return {
    ...address,
    formatted: formatAddress(address),
  } as never;
}

/** The lists for the apps' forms, without the matching-only aliases. */
export function countryForForm(country: CountryPlaces) {
  const plain = ({ code, name }: Place) => ({ code, name });
  return {
    code: country.code,
    name: country.name,
    labels: country.labels,
    states: country.states.map((s) => ({
      ...plain(s),
      lgas: s.lgas?.map((l) => ({
        ...plain(l),
        cities: l.cities?.map(plain) ?? null,
      })) ?? null,
    })),
  };
}

export const COUNTRIES = PLACES;
