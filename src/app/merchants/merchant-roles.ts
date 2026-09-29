import { HttpStatus } from '@nestjs/common';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { MerchantRole } from './schemas/merchant-user.schema';

/**
 * What each staff role may do (MER-26). Every signed-in staff member can
 * see the organisation's figures; only these roles can change money or the
 * purposes it is held in.
 */
export const CAN_MOVE_MONEY: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
  MerchantRole.TREASURER,
];

export const CAN_MANAGE_PURPOSES: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
];

/** 403 with INSUFFICIENT_PERMISSIONS when the staff member's role isn't allowed. */
export function assertRole(
  staff: { role: MerchantRole },
  allowed: readonly MerchantRole[],
  action: string,
): void {
  if (allowed.includes(staff.role)) return;
  throw new CustomException(
    `Only an organisation ${allowed.join(', ')} can ${action}.`,
    HttpStatus.FORBIDDEN,
    ErrorCodes.INSUFFICIENT_PERMISSIONS,
  );
}
