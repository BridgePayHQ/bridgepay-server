export enum UserRole {
  USER = 'USER',
  ADMIN = 'ADMIN',
  SUPER_ADMIN = 'SUPER_ADMIN',
  ACCOUNT_OFFICER = 'ACCOUNT_OFFICER',
  /** Finds customers and solves their problems; never approves KYC. */
  CUSTOMER_SERVICE = 'CUSTOMER_SERVICE',
  /** Approves or rejects KYC and KYB, saying why and what to do next. */
  COMPLIANCE_LEAD = 'COMPLIANCE_LEAD',
  /** Growth figures only: no customer contact details or money actions. */
  MARKETING_LEAD = 'MARKETING_LEAD',
  /** Volumes, revenue and targets; read-only on money. */
  FINANCE_ANALYST = 'FINANCE_ANALYST',
  /** Collects revenue and requests fee refunds; never approves a refund. */
  FINANCE_MANAGER = 'FINANCE_MANAGER',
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
  UserRole.COMPLIANCE_LEAD,
  UserRole.MARKETING_LEAD,
  UserRole.FINANCE_ANALYST,
  UserRole.FINANCE_MANAGER,
];

/** Roles a Super Admin may invite. Super Admin itself is never invited. */
export const INVITABLE_STAFF_ROLES: UserRole[] = [
  UserRole.ADMIN,
  UserRole.ACCOUNT_OFFICER,
  UserRole.CUSTOMER_SERVICE,
  UserRole.COMPLIANCE_LEAD,
  UserRole.MARKETING_LEAD,
  UserRole.FINANCE_ANALYST,
  UserRole.FINANCE_MANAGER,
];

/** Who may see BridgePay's revenue (fees, commission shares, net revenue). */
export const REVENUE_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.FINANCE_ANALYST,
  UserRole.FINANCE_MANAGER,
];

/** Who may approve or reject KYC (individuals and business accounts) and KYB. */
export const KYC_REVIEW_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.COMPLIANCE_LEAD,
];

/** Who may run a revenue collection now and ask for a fee to be refunded. */
export const REVENUE_COLLECT_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
  UserRole.FINANCE_MANAGER,
];

/** Who may approve or reject a fee refund (never their own request). */
export const FEE_REFUND_APPROVE_ROLES: UserRole[] = [
  UserRole.SUPER_ADMIN,
  UserRole.ADMIN,
];
