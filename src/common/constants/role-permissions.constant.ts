import { Permission } from '../enums/permissions.enum';
import { UserRole } from '../enums/roles.enum';

export const ROLE_PERMISSIONS: Record<UserRole, Permission[]> = {
  [UserRole.SUPER_ADMIN]: Object.values(Permission),

  [UserRole.ADMIN]: [
    // User Management
    Permission.CREATE_USER,
    Permission.READ_USER,
    Permission.UPDATE_USER,
    Permission.LIST_USERS,
    Permission.MANAGE_USER_ROLES,

    // KYC
    Permission.APPROVE_KYC,
    Permission.REJECT_KYC,
    Permission.VIEW_KYC,
    Permission.UPDATE_KYC,

    // Transactions
    Permission.VIEW_TRANSACTIONS,
    Permission.APPROVE_TRANSACTIONS,
    Permission.REJECT_TRANSACTIONS,
    Permission.REVERSE_TRANSACTIONS,
    Permission.PROCESS_TRANSACTIONS,

    // System Settings
    Permission.VIEW_SYSTEM_SETTINGS,
    Permission.MANAGE_SYSTEM_SETTINGS,

    // Audit Logs
    Permission.VIEW_AUDIT_LOGS,
    Permission.EXPORT_AUDIT_LOGS,
    Permission.CREATE_AUDIT_LOGS,
    Permission.MANAGE_AUDIT_SETTINGS,

    // System Health
    Permission.VIEW_SYSTEM_HEALTH,
    Permission.MANAGE_SYSTEM_HEALTH,
    Permission.CONFIGURE_HEALTH_CHECKS,
    Permission.VIEW_PROVIDER_HEALTH,
    Permission.MANAGE_PROVIDER_HEALTH,

    // Reports
    Permission.GENERATE_REPORTS,
    Permission.VIEW_REPORTS,
    Permission.EXPORT_REPORTS,

    // Revenue
    Permission.VIEW_REVENUE,
    Permission.COLLECT_REVENUE,
    Permission.REQUEST_FEE_REFUND,
    Permission.APPROVE_FEE_REFUND,

    // Support
    Permission.MANAGE_SUPPORT_TICKETS,
    Permission.VIEW_SUPPORT_TICKETS,
    Permission.RESPOND_TO_SUPPORT_TICKETS,

    // Payment Assistant
    Permission.MANAGE_PAYMENT_ASSISTANTS,
    Permission.VIEW_PAYMENT_ASSISTANTS,
    Permission.ASSIGN_PAYMENT_ASSISTANTS,
  ],

  [UserRole.ACCOUNT_OFFICER]: [
    // User Management
    Permission.READ_USER,
    Permission.UPDATE_USER,
    Permission.LIST_USERS,

    // KYC
    Permission.VIEW_KYC,
    Permission.UPDATE_KYC,

    // Transactions
    Permission.VIEW_TRANSACTIONS,
    Permission.APPROVE_TRANSACTIONS,
    Permission.REJECT_TRANSACTIONS,
    Permission.PROCESS_TRANSACTIONS,

    // Support
    Permission.VIEW_SUPPORT_TICKETS,
    Permission.RESPOND_TO_SUPPORT_TICKETS,

    // Reports
    Permission.VIEW_REPORTS,

    // Payment Assistant
    Permission.VIEW_PAYMENT_ASSISTANTS,
    Permission.ASSIGN_PAYMENT_ASSISTANTS,

    // System Health
    Permission.VIEW_SYSTEM_HEALTH,
    Permission.VIEW_PROVIDER_HEALTH,
  ],

  [UserRole.CUSTOMER_SERVICE]: [
    // User Management
    Permission.READ_USER,
    Permission.LIST_USERS,

    // KYC
    Permission.VIEW_KYC,

    // Transactions
    Permission.VIEW_TRANSACTIONS,

    // Support
    Permission.VIEW_SUPPORT_TICKETS,
    Permission.RESPOND_TO_SUPPORT_TICKETS,

    // Reports
    Permission.VIEW_REPORTS,

    // System Health
    Permission.VIEW_SYSTEM_HEALTH,
    Permission.VIEW_PROVIDER_HEALTH,
  ],

  [UserRole.USER]: [
    // User Management
    Permission.READ_USER,
    Permission.UPDATE_USER,

    // KYC
    Permission.VIEW_KYC,
    Permission.UPDATE_KYC,

    // Transactions
    Permission.VIEW_TRANSACTIONS,
    Permission.CREATE_TRANSACTIONS,

    // Cards
    Permission.CREATE_CARD,
    Permission.VIEW_CARD,
    Permission.UPDATE_CARD,
    Permission.DELETE_CARD,
    Permission.FREEZE_CARD,
    Permission.UNFREEZE_CARD,

    // Wallet
    Permission.CREATE_WALLET,
    Permission.VIEW_WALLET,
    Permission.UPDATE_WALLET,

    // Account
    Permission.CREATE_ACCOUNT,
    Permission.VIEW_ACCOUNT,
    Permission.UPDATE_ACCOUNT,
    Permission.CLOSE_ACCOUNT,

    // Support
    Permission.VIEW_SUPPORT_TICKETS,

    // System Health
    Permission.VIEW_PROVIDER_HEALTH,
  ],

  [UserRole.PAYMENT_ASSISTANT]: [
    // Transactions
    Permission.VIEW_TRANSACTIONS,
    Permission.CREATE_TRANSACTIONS,
    Permission.PROCESS_TRANSACTIONS,

    // Cards
    Permission.VIEW_CARD,
    Permission.FREEZE_CARD,
    Permission.UNFREEZE_CARD,

    // Wallet
    Permission.VIEW_WALLET,

    // Account
    Permission.VIEW_ACCOUNT,
  ],

  // Merchant staff are scoped by their MerchantRole inside the merchants
  // module; they hold none of the admin/consumer permissions.
  [UserRole.MERCHANT]: [],
  [UserRole.MARKETING_LEAD]: [Permission.VIEW_REPORTS],

  [UserRole.COMPLIANCE_LEAD]: [
    Permission.READ_USER,
    Permission.LIST_USERS,
    Permission.VIEW_KYC,
    Permission.APPROVE_KYC,
    Permission.REJECT_KYC,
  ],

  [UserRole.FINANCE_ANALYST]: [
    Permission.VIEW_TRANSACTIONS,
    Permission.VIEW_REPORTS,
    Permission.EXPORT_REPORTS,
    Permission.VIEW_REVENUE,
  ],

  [UserRole.FINANCE_MANAGER]: [
    Permission.VIEW_TRANSACTIONS,
    Permission.VIEW_REPORTS,
    Permission.EXPORT_REPORTS,
    Permission.VIEW_REVENUE,
    Permission.COLLECT_REVENUE,
    Permission.REQUEST_FEE_REFUND,
  ],
};
