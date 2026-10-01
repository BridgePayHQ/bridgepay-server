import type { MerchantUser } from './schemas/merchant-user.schema';

/**
 * "invited" from the owner's invitation until the person sets a password
 * from its link; "active" after that, and always for the director who
 * registered the organisation.
 */
export function staffStatus(
  s: Pick<MerchantUser, 'invited_at' | 'invite_accepted_at'>,
): 'active' | 'invited' {
  return s.invited_at && !s.invite_accepted_at ? 'invited' : 'active';
}
