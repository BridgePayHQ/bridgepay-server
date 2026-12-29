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

/**
 * An approver can't send money but can ask for a transfer, which someone
 * in CAN_MOVE_MONEY then approves (TransferRequestsService).
 */
export const CAN_REQUEST_TRANSFERS: readonly MerchantRole[] = [
  MerchantRole.APPROVER,
];

/** Who may pick a bank, confirm a recipient and price a transfer. */
export const CAN_PREPARE_TRANSFERS: readonly MerchantRole[] = [
  ...CAN_MOVE_MONEY,
  ...CAN_REQUEST_TRANSFERS,
];

export const CAN_MANAGE_PURPOSES: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
];

/** What people see: the organisation's creator is stored as owner, shown as Super Admin. */
export const ROLE_LABELS: Record<MerchantRole, string> = {
  [MerchantRole.OWNER]: 'Super Admin',
  [MerchantRole.ADMIN]: 'admin',
  [MerchantRole.TREASURER]: 'treasurer',
  [MerchantRole.APPROVER]: 'approver',
};

/** 403 with INSUFFICIENT_PERMISSIONS when the staff member's role isn't allowed. */
export function assertRole(
  staff: { role: MerchantRole },
  allowed: readonly MerchantRole[],
  action: string,
): void {
  if (allowed.includes(staff.role)) return;
  const names = allowed.map((role) => ROLE_LABELS[role]);
  const list =
    names.length > 1
      ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
      : names[0];
  throw new CustomException(
    `Only ${/^[AEIOU]/.test(list) ? 'an' : 'a'} ${list} can ${action}.`,
    HttpStatus.FORBIDDEN,
    ErrorCodes.INSUFFICIENT_PERMISSIONS,
  );
}
