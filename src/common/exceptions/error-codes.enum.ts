/**
 * Enum representing error codes used across the application.
 * Each code maps to a specific type of error for consistent error handling.
 *
 * Ranges:
 *  - 1xxx: Authentication & Authorization
 *  - 2xxx: Validation
 *  - 3xxx: Resource
 *  - 4xxx: Provider / External API
 *  - 5xxx: Transaction / Financial
 *  - 6xxx: Account
 *  - 7xxx: Card
 *  - 9xxx: System / Internal
 */
export enum ErrorCodes {
  // Authentication & Authorization (1xxx)
  UNAUTHORIZED = 1001,
  INVALID_CREDENTIALS = 1002,
  TOKEN_EXPIRED = 1003,
  INSUFFICIENT_PERMISSIONS = 1004,
  INVALID_TOKEN = 1005,
  OTP_ATTEMPTS_EXCEEDED = 1006,

  // Validation (2xxx)
  VALIDATION_ERROR = 2001,
  INVALID_INPUT = 2002,
  MISSING_REQUIRED_FIELD = 2003,
  INVALID_FORMAT = 2004,

  // Resource (3xxx)
  RESOURCE_NOT_FOUND = 3001,
  RESOURCE_ALREADY_EXISTS = 3002,
  RESOURCE_CONFLICT = 3003,
  /** This BVN/NIN (or the phone linked to it) already has an account of this kind. */
  IDENTITY_ALREADY_REGISTERED = 3004,
  /** Too many paid BVN/NIN lookups (or wrong identity codes); details.reason says which. */
  IDENTITY_LOOKUP_LIMIT = 3005,

  // Provider / External API (4xxx)
  PROVIDER_ERROR = 4001,
  PROVIDER_UNAVAILABLE = 4002,
  PROVIDER_TIMEOUT = 4003,
  PROVIDER_INVALID_RESPONSE = 4004,

  // Transaction / Financial (5xxx)
  TRANSACTION_FAILED = 5001,
  INSUFFICIENT_FUNDS = 5002,
  INVALID_TRANSACTION = 5003,
  DUPLICATE_TRANSACTION = 5004,
  SELF_TRANSFER = 5005,
  TRANSFER_FAILED = 5006,
  PIN_REQUIRED = 5007,
  TRANSFER_ALREADY_CONFIRMED = 5008,
  TRANSFER_EXPIRED = 5009,
  PIN_LOCKED = 5010,
  /** The fee changed since it was shown; show the new one and confirm again. */
  PRICE_CHANGED = 5011,

  // Savings (51xx)
  SAVINGS_LOCKED = 5101,
  SAVINGS_PLAN_LIMIT = 5102,
  SAVINGS_MIN_AMOUNT = 5103,
  SAVINGS_NOT_ENABLED = 5104,
  SAVINGS_QUOTE_EXPIRED = 5105,
  SAVINGS_PLAN_NOT_EMPTY = 5106,

  // Account (6xxx)
  ACCOUNT_CREATION_FAILED = 6001,
  MAX_ACCOUNT_LIMIT_REACHED = 6002,
  TIER_LIMIT_EXCEEDED = 6003,
  ACCOUNT_DISABLED = 6004,

  // Card (7xxx)
  CARD_CREATION_FAILED = 7001,
  CARD_RETRIEVAL_FAILED = 7002,
  CARD_FUNDING_FAILED = 7003,

  // Idempotency (8xxx)
  IDEMPOTENCY_KEY_MISSING = 8001,
  IDEMPOTENCY_KEY_REUSED = 8002,
  IDEMPOTENCY_CONFLICT = 8003,

  // System / Internal (9xxx)
  INTERNAL_SERVER_ERROR = 9001,
  DATABASE_ERROR = 9002,
  NETWORK_ERROR = 9003,
  UNEXPECTED_ERROR = 9999,
}
