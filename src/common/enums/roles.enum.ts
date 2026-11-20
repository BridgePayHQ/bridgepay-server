export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
  ACCOUNT_OFFICER = 'ACCOUNT_OFFICER',
  CUSTOMER_SERVICE = 'CUSTOMER_SERVICE',
  /** Growth figures only: no customer contact details or money actions. */
  MARKETING_LEAD = 'MARKETING_LEAD',
  /** Volumes, revenue and targets; read-only on money. */
  FINANCE_ANALYST = 'FINANCE_ANALYST',
  PAYMENT_ASSISTANT = 'PAYMENT_ASSISTANT',
  /** Staff member of a merchant organisation (src/app/merchants). */
  MERCHANT = 'MERCHANT',
}

/** Every BridgePay staff role that signs in to the admin dashboard. */
export const STAFF_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.ACCOUNT_OFFICER,
  UserRole.CUSTOMER_SERVICE,
  UserRole.MARKETING_LEAD,
  UserRole.FINANCE_ANALYST,
];

/** Roles a Super Admin may invite. Super Admin itself is never invited. */
export const INVITABLE_STAFF_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.ACCOUNT_OFFICER,
  UserRole.CUSTOMER_SERVICE,
  UserRole.MARKETING_LEAD,
  UserRole.FINANCE_ANALYST,
];
