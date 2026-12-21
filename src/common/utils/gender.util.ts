/**
 * SafeHaven's identity record gives gender as a code ("m" / "f") but
 * providers also send "M", "Male" or "FEMALE". Stored as MALE / FEMALE;
 * anything else is not guessed (undefined), so it can be filled in later.
 */
export function parseGender(raw: unknown): 'MALE' | 'FEMALE' | undefined {
  if (typeof raw !== 'string') return undefined;
  const v = raw.trim().toLowerCase();
  if (v === 'm' || v === 'male') return 'MALE';
  if (v === 'f' || v === 'female') return 'FEMALE';
  return undefined;
}

/** The gender in a stored IDENTITY_VALIDATE response, top level or nested. */
export function genderFromIdentityResponse(
  response: Record<string, unknown> | null | undefined,
): 'MALE' | 'FEMALE' | undefined {
  if (!response) return undefined;
  const nested = response.providerResponse as Record<string, unknown> | undefined;
  return parseGender(response.gender) ?? parseGender(nested?.gender);
}
