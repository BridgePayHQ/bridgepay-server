# BridgePay Backend → Server Overhaul

Phased porting guide from `bridgepay-backend/src` to `bridgepay-server/src`.
Modules are ranked by **porting priority** — dependencies-first, then core features, then auxiliary features.

---

## Legend

- ⚪ **Phase 0 — Coding Standards & Foundations** ✅ (style guide + reusable utilities)
- 🔴 **Phase 1 — Foundation** ✅ (must port first, everything depends on these)
- 🟠 **Phase 2 — Core Business** (primary user-facing features)
- 🟡 **Phase 3 — Financial Operations** (money movement, cards, payments)
- 🟢 **Phase 4 — Admin & Compliance** (admin tools, KYC, audit)
- 🔵 **Phase 5 — Auxiliary** (analytics, assistants, nice-to-haves)

---

## ⚪ Phase 0 — Coding Standards & Foundations ✅

Established before any module porting begins. All code must follow [NEST_CODING_STYLE.md](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-server/NEST_CODING_STYLE.md).

### 0.1 Style Guide

| File                   | Purpose                                                                                               |
| ---------------------- | ----------------------------------------------------------------------------------------------------- |
| `NEST_CODING_STYLE.md` | Canonical coding style (architecture, controllers, services, DTOs, exceptions, responses, pagination) |

### 0.2 Utility Foundations (already in `src/common/`)

| File                                     | Purpose                                                               |
| ---------------------------------------- | --------------------------------------------------------------------- |
| `exceptions/error-codes.enum.ts`         | Application error code ranges (1xxx–9xxx)                             |
| `exceptions/error-response.interface.ts` | Typed error response payload                                          |
| `exceptions/base.exception.ts`           | Base exception with `errorCode` + `details`                           |
| `exceptions/app.exception-filter.ts`     | Global `@Catch()` filter → consistent JSON errors                     |
| `interceptors/response.interceptor.ts`   | Wraps returns into `{ status, message, data, _links }` (HATEOAS) + `@ResponseMessage()` + `@HateoasLinks()`. Auto-generates pagination links (`first/prev/self/next/last`) for `mongoose-paginate-v2` results. |
| `decorators/index.ts`                    | `@CurrentUser`, `@Public`, `@Roles`, `@RequirePermissions`, `@ResponseMessage`, `@HateoasLinks` |
| `dtos/pagination.dto.ts`                 | Shared `PaginationDto` for `mongoose-paginate-v2`                     |
| `enums/roles.enum.ts`                    | `UserRole` constants                                                  |
| `enums/permissions.enum.ts`              | `Permission` constants                                                |

### 0.3 Pagination Strategy

- **`PaginationDto`**: Used in controllers to validate and type incoming search/page/limit queries.
- **`mongoose-paginate-v2`**: Plugin for schemas to enable `.paginate()` on models.
- **`mongoose-aggregate-paginate-v2`**: Plugin for schemas to enable `.aggregatePaginate()` on pipelines.
- **Synergy**: Controllers receive `PaginationDto`, validate it, and pass its values (page, limit, sort) directly to the plugin methods.
- **Result**: Plugins return the standardized envelope `{ docs, totalDocs, limit, page, totalPages, ... }`.
- **Constraint**: **No manual pagination utils** — always return the plugin result directly.

---

## 🔴 Phase 1 — Foundation (Infrastructure Layer) ✅

These have **zero** API endpoints but are imported everywhere. Port these first.

### 1.1 `common/` — Shared Utilities ✅

> **Source:** `src/common/` (14 subdirectories, 71 files)

| Subdirectory    | Status     | Notes                                                                                                                                      |
| --------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `decorators/`   | ✅ Phase 0 | `@CurrentUser`, `@Public`, `@Roles`, `@RequirePermissions`                                                                                 |
| `guards/`       | ✅         | `RolesGuard` — reads `user.roles` array; integrates with `hasRole()`/`hasPermission()` in Phase 2                                          |
| `enums/`        | ✅         | `UserRole` (6 roles incl. `ACCOUNT_OFFICER`, `CUSTOMER_SERVICE`), `Permission` (70+ granular permissions)                                  |
| `dtos/`         | ✅ Phase 0 | `PaginationDto`                                                                                                                            |
| `exceptions/`   | ✅         | `BaseException`, `AuthException`, `DatabaseException`, `ProviderException`, `ValidationException`, `CustomException`, `AppExceptionFilter` |
| `interceptors/` | ✅ Phase 0 | `ResponseInterceptor`                                                                                                                      |
| `constants/`    | ✅         | `ROLE_PERMISSIONS` map                                                                                                                     |
| `schemas/`      | ✅         | `Address`, `Country`, `State`, `LGA`, `Status` (+ all status enums), `Guarantor`, `NextOfKin`, `UserAuditLog`, `Dispute`                   |
| `utils/`        | ✅         | `hashPassword`, `comparePassword`, `compareTransactionPin`                                                                                 |
| `http/`         | ⏳ Phase 4 | Maplerad, SafeHaven, TheSafeHaven HTTP clients                                                                                             |
| `sudo/`         | ⏳ Phase 4 | Sudo API integration client                                                                                                                |
| `test-data/`    | ⏳ Phase 5 | Test fixtures                                                                                                                              |

---

### 1.2 `config/` — Application Configuration ✅

> **Source:** `src/config/` (5 files)

| File                                    | Status        | Notes                                                                                             |
| --------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------- |
| `config/interfaces/config.interface.ts` | ✅ **New**    | Extracted from `master/interfaces/` — config no longer depends on a feature module                |
| `configuration.ts`                      | ✅            | All provider configs (Sudo, Maplerad, SafeHaven), system settings, health config                  |
| `logger.config.ts`                      | ✅            | Winston logger — console + file transports (error.log, combined.log)                              |
| `mailer.config.ts`                      | ➖ Not ported | Backend used `@nestjs-modules/mailer`; replaced by `MailModule` (Resend + Nodemailer)             |
| `countries.ts`                          | ➖ Deferred   | Static reference data — moved to `database/` alongside seeds when `DataSeeder` is built (Phase 2) |
| `states-and-lgas.ts`                    | ➖ Deferred   | Same as above                                                                                     |

---

### 1.3 `contracts/` — Shared Interfaces ✅

> **Source:** `src/contracts/` (5 files)

| File                        | Status | Notes                                                                                   |
| --------------------------- | ------ | --------------------------------------------------------------------------------------- |
| `user.interface.ts`         | ✅     | `IUser`, `IUserPhone`, `IUserAddress` — added `safehaven_id` field missing from backend |
| `transaction.interface.ts`  | ✅     | `ITransaction` + `TransactionMode`, `TransactionStatus`, `TransactionType` enums        |
| `wallet.interface.ts`       | ✅     | `IWallet`                                                                               |
| `user-service.interface.ts` | ✅     | `IUserService` + `USER_SERVICE_TOKEN` injection token                                   |
| `index.ts`                  | ✅     | Barrel export                                                                           |

---

### 1.4 `database/` — Database Layer ✅ (scaffold)

> **Source:** `src/database/` (16 files)

| Item                                       | Status     | Notes                                                        |
| ------------------------------------------ | ---------- | ------------------------------------------------------------ |
| `seeds/seed.command.ts`                    | ✅         | CLI command scaffold — seeders wired in per phase            |
| `seeds/seed.module.ts`                     | ✅         | Lean module with phase-by-phase comments for adding seeders  |
| `seeds/data.seed.ts`                       | ⏳ Phase 2 | Depends on User, Wallet, Card, KYC, PaymentAssistant schemas |
| `seeds/config.seed.ts`                     | ⏳ Phase 4 | Depends on SystemConfig schema                               |
| `seeds/exchange-rate.seed.ts`              | ⏳ Phase 3 | Depends on ExchangeRate schema                               |
| `seeds/service-fee.seed.ts`                | ⏳ Phase 3 | Depends on ServiceFee schema                                 |
| `schemas/provider-health-entity.schema.ts` | ⏳ Phase 4 | Belongs with ProviderHealth module                           |
| `schemas/routing-history.schema.ts`        | ⏳ Phase 4 | Belongs with ProviderRouter module                           |
| `migrations/`                              | ⏳ Phase 2 | Both migrations depend on User schema                        |

---

### 1.5 `templates/` — Email Templates ✅

> **Source:** `src/templates/` (17 files)

All templates copied into `src/templates/email/`. Three payment templates (`payment-confirmed.html`, `payment-recorded.html`, `payment-rejected.html`) moved from root into `email/` for consistency. All email templates now live under one directory.

---

### 1.6 `app/modules/` — Shared Modules ✅

> **Source:** `src/app/modules/` (6 files)

| File                                    | Status | Notes                                                                                                                                                         |
| --------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mail/interfaces/mail.interface.ts`     | ✅     | `IMailOptions`, `IEmailTrackingInfo`, `IEmailProviderConfig`, `EmailProvider` enum                                                                            |
| `mail/providers/base-mail.provider.ts`  | ✅     | Abstract base with retry logic and tracking info formatting                                                                                                   |
| `mail/providers/resend.provider.ts`     | ✅     | **One and only** email provider via Resend SDK                                                                                                                |
| `mail/providers/nodemailer.provider.ts` | ✅     | Retained (unused in send path) — Resend SMTP transport available if needed                                                                                    |
| `mail/events/mail.events.ts`            | ✅     | `MailEvents` enum (`mail.send`, `mail.send-bulk`), `SendMailEvent`, `SendBulkMailEvent` payload classes                                                       |
| `mail/listeners/mail.listener.ts`       | ✅     | `MailEventListener` — `@OnEvent` handlers for single and bulk sends; bulk uses batching + `Promise.allSettled`                                                |
| `mail/mail.service.ts`                  | ✅     | Uses `ResendMailProvider` directly (no primary/fallback switching); `sendMail` (awaitable), `emitMail` + `emitBulkMail` (fire-and-forget via `EventEmitter2`) |
| `mail/mail.module.ts`                   | ✅     | `@Global()` module — registers `MailService` + `MailEventListener`; `MailService` available everywhere without re-importing                                   |

---

### 1.7 `main.ts` & `app.module.ts` — App Bootstrap ✅

> **Source:** `src/main.ts`, `src/app/app.module.ts`, `src/app/app.controller.ts`, `src/cli.ts`

| File                | Status     | Notes                                                                                                                                                                        |
| ------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `main.ts`           | ✅         | Winston logger (Premium), global prefix `/api`, body parser (15MB), CORS (dev permissive / prod restrictive), Helmet, cookie-parser, compression, URI versioning, Swagger (excluded from prefix), global pipes/filters/interceptors |
| `app.module.ts`     | ✅         | `ConfigModule` (with `configuration.ts`), `EventEmitterModule`, `MongooseModule`, `JwtModule` (global), `MailModule` — feature modules added per phase                       |
| `app.controller.ts` | ✅         | Root health check (`/`) — provides API status and timestamp.                                                                                                                |
| `app.service.ts`    | ➖ Removed | Unused stub — deleted                                                                                                                                                        |
| `cli.ts`            | ✅         | `nestjs-command` CLI entry point for running seed commands                                                                                                                   |

---

## 🟠 Phase 2 — Core Business (Auth, Users, Wallets) ✅ (Auth in progress)

### 2.1 Auth Module (~11 endpoints) ✅

> **Source:** `src/app/auth/` (15 files)

| Method  | Route                            | Handler                                  | Description                     |
| ------- | -------------------------------- | ---------------------------------------- | ------------------------------- |
| `POST`  | `/auth/signup`                   | `AuthController.signup`                  | User registration               |
| `POST`  | `/auth/verify-email`             | `AuthController.verifyEmail`             | Verify email OTP                |
| `POST`  | `/auth/resend-otp`               | `AuthController.resendOtp`               | Resend verification OTP         |
| `POST`  | `/auth/login`                    | `AuthController.login`                   | User login                      |
| `POST`  | `/auth/send-email-verification`  | `AuthController.sendEmailVerification`   | Send email verification         |
| `POST`  | `/auth/verify-initial-email`     | `AuthController.verifyInitialEmail`      | Verify initial email            |
| `POST`  | `/auth/check-email-verification` | `AuthController.checkEmailVerification`  | Check verification status       |
| `POST`  | `/auth/forgot-password`          | `PasswordResetController.forgotPassword` | Initiate password reset         |
| `POST`  | `/auth/verify-reset-otp`         | `PasswordResetController.verifyResetOTP` | Verify reset OTP                |
| `POST`  | `/auth/reset-password`           | `PasswordResetController.resetPassword`  | Reset password                  |
| `PATCH` | `/auth/change-password`          | `PasswordResetController.changePassword` | Change password (authenticated) |

**Controller files:**

- [auth.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/auth/controllers/auth.controller.ts)
- [password-reset.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/auth/controllers/password-reset.controller.ts)

**Service files:**

- [auth.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/auth/services/auth.service.ts)
- [otp.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/auth/services/otp/otp.service.ts)

---

### 2.2 Users Module (~11 endpoints)

> **Source:** `src/app/users/` (8 files)

| Method   | Route                    | Handler                                | Description                          |
| -------- | ------------------------ | -------------------------------------- | ------------------------------------ |
| `GET`    | `/users/profile`         | `UsersController.getProfile`           | Get current user profile             |
| `POST`   | `/users/bvn/send-otp`    | `UsersController.sendBvnValidationOtp` | Send BVN validation OTP              |
| `POST`   | `/users/bvn/verify`      | `UsersController.verifyBvn`            | Verify BVN                           |
| `GET`    | `/users`                 | `UsersController.getAllUsers`          | List all users (admin)               |
| `GET`    | `/users/:id`             | `UsersController.getUser`              | Get user by ID                       |
| `PUT`    | `/users/:id`             | `UsersController.updateUser`           | Update user                          |
| `DELETE` | `/users/:id`             | `UsersController.deleteUser`           | Delete user                          |
| `GET`    | `/users/:id/wallets`     | `UsersController.getUserWallets`       | Get user wallets                     |
| `GET`    | `/users/:id/accounts`    | `UsersController.getUserAccounts`      | Get user accounts (with auto-create) |
| `POST`   | `/users/transaction-pin` | `UsersController.createTransactionPin` | Create transaction PIN               |
| `PATCH`  | `/users/transaction-pin` | `UsersController.updateTransactionPin` | Update transaction PIN               |

**Controller:** [users.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/users/controllers/users.controller.ts)
**Service:** [users.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/users/services/users.service.ts)

---

### 2.3 Wallets Module (no API controller — internal service)

> **Source:** `src/app/wallets/` (4 files)

No dedicated controller — used internally by other modules.

**Service:** [wallet.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/wallets/services/wallet.service.ts)

- `getWalletByUserId()` — Get wallet by user
- `checkWalletBalance()` — Balance check
- `processWalletTransaction()` — Credit/debit with MongoDB transactions
- `creditWallet()` / `debitWallet()` — Convenience methods

---

## 🟡 Phase 3 — Financial Operations

### 3.1 Transactions Module (~8 endpoints)

> **Source:** `src/app/transactions/` (16 files)

| Method | Route                                 | Handler                                      | Description                |
| ------ | ------------------------------------- | -------------------------------------------- | -------------------------- |
| `GET`  | `/transactions`                       | `TransactionsController.getTransactions`     | List user transactions     |
| `GET`  | `/transactions/:transactionId`        | `TransactionsController.getTransaction`      | Get transaction details    |
| `GET`  | `/transactions/:transactionId/verify` | `TransactionsController.verifyTransaction`   | Verify transaction (admin) |
| `GET`  | `/transactions/banks`                 | `TransactionsController.getBanks`            | List banks                 |
| `POST` | `/transactions/verify-account`        | `TransactionsController.verifyAccount`       | Bank account name enquiry  |
| `POST` | `/transactions/transfer`              | `TransactionsController.transferFunds`       | Initiate bank transfer     |
| `GET`  | `/transactions/:transactionId/status` | `TransactionsController.checkTransferStatus` | Check transfer status      |
| `GET`  | `/transactions/transfer-history`      | `TransactionsController.getTransferHistory`  | Transfer history           |

**Controller:** [transactions.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/transactions/controllers/transactions.controller.ts)
**Services:**

- [transactions.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/transactions/services/transactions.service.ts)
- [safehaven-transfer.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/transactions/services/transfers/safehaven-transfer.service.ts)

---

### 3.2 Transfer Module (~3 endpoints)

> **Source:** `src/app/transfer/` (13 files)

| Method | Route                | Handler                          | Description       |
| ------ | -------------------- | -------------------------------- | ----------------- |
| `POST` | `/transfers`         | `TransferController.transfer`    | Initiate transfer |
| `GET`  | `/transfers/banks`   | `TransferController.banks`       | List banks        |
| `POST` | `/transfers/enquiry` | `TransferController.nameEnquiry` | Name enquiry      |

**Controller:** [transfer.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/transfer/controllers/transfer.controller.ts)
**Service:** [transfer.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/transfer/services/transfer.service.ts)

---

### 3.3 Cards Module (~5 endpoints)

> **Source:** `src/app/cards/` (8 files)

| Method | Route             | Handler                      | Description                  |
| ------ | ----------------- | ---------------------------- | ---------------------------- |
| `GET`  | `/cards`          | `CardsController.getCards`   | List user cards              |
| `GET`  | `/cards/:id`      | `CardsController.getCard`    | Get card details             |
| `POST` | `/cards`          | `CardsController.createCard` | Create virtual/physical card |
| `POST` | `/cards/:id/fund` | `CardsController.fundCard`   | Fund a card                  |
| `POST` | `/cards/webhook`  | `CardsController.webhook`    | Card provider webhook        |

**Controller:** [cards.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/cards/controllers/cards.controller.ts)
**Service:** [cards.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/cards/services/cards.service.ts)

---

### 3.4 Exchange Rate Module (~7 endpoints)

> **Source:** `src/app/exchange-rate/` (8 files)

| Method | Route                            | Handler                                            | Description              |
| ------ | -------------------------------- | -------------------------------------------------- | ------------------------ |
| `GET`  | `/exchange-rates`                | `ExchangeRateController.getCurrentRates`           | Get current rates        |
| `POST` | `/exchange-rates`                | `ExchangeRateController.updateExchangeRate`        | Update rate (admin)      |
| `GET`  | `/exchange-rates/history`        | `ExchangeRateController.getRateHistory`            | Rate history             |
| `GET`  | `/exchange-rates/calculate`      | `ExchangeRateController.calculateNairaEquivalent`  | Calculate NGN equivalent |
| `GET`  | `/exchange-rates/convert`        | `ExchangeRateController.convertCurrency`           | Currency conversion      |
| `GET`  | `/exchange-rates/:currency`      | `ExchangeRateController.getExchangeRateByCurrency` | Rate by currency         |
| `GET`  | `/exchange-rates/live/:currency` | `ExchangeRateController.getLiveRate`               | Live rate                |

**Controller:** [exchange-rate.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/exchange-rate/controllers/exchange-rate.controller.ts)
**Service:** [exchange-rate.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/exchange-rate/services/exchange-rate.service.ts)

---

### 3.5 Service Fee Module (~4 endpoints)

> **Source:** `src/app/service-fee/` (7 files)

| Method | Route                     | Handler                                        | Description        |
| ------ | ------------------------- | ---------------------------------------------- | ------------------ |
| `GET`  | `/service-fees`           | `ServiceFeeController.getServiceFees`          | Get fee structures |
| `POST` | `/service-fees`           | `ServiceFeeController.updateServiceFee`        | Update fee (admin) |
| `POST` | `/service-fees/calculate` | `ServiceFeeController.calculateFee`            | Calculate fee      |
| `GET`  | `/service-fees/:currency` | `ServiceFeeController.getServiceFeeByCurrency` | Fee by currency    |

**Controller:** [service-fee.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/service-fee/controllers/service-fee.controller.ts)
**Service:** [service-fee.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/service-fee/services/service-fee.service.ts)

---

### 3.6 Currencies Module (~1 endpoint)

> **Source:** `src/app/currencies/` (6 files)

| Method | Route              | Handler                                | Description       |
| ------ | ------------------ | -------------------------------------- | ----------------- |
| `GET`  | `/currencies/rate` | `CurrenciesController.getCurrencyRate` | Get currency rate |

**Controller:** [currencies.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/currencies/controllers/currencies.controller.ts)
**Service:** [currencies.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/currencies/services/currencies.service.ts)

---

### 3.7 Payment Requests Module (~14 endpoints)

> **Source:** `src/app/payment-requests/` (13 files)

| Method   | Route                                                  | Handler                    | Description                |
| -------- | ------------------------------------------------------ | -------------------------- | -------------------------- |
| `GET`    | `/payment-requests/check-balance`                      | `checkWalletBalance`       | Check wallet balance       |
| `GET`    | `/payment-requests`                                    | `getPaymentRequests`       | List payment requests      |
| `GET`    | `/payment-requests/:requestId`                         | `getPaymentRequest`        | Get payment request        |
| `POST`   | `/payment-requests`                                    | `createPaymentRequest`     | Create payment request     |
| `PATCH`  | `/payment-requests/:id/status`                         | `updateStatus`             | Update status              |
| `POST`   | `/payment-requests/:requestId/process`                 | `processPayment`           | Process payment            |
| `PATCH`  | `/payment-requests/:id/payment-method`                 | `updatePaymentMethod`      | Update payment method      |
| `GET`    | `/payment-requests/:id/bank-details`                   | `getBankDetails`           | Get bank details           |
| `POST`   | `/payment-requests/:id/confirm-transfer`               | `confirmBankTransfer`      | Confirm bank transfer      |
| `DELETE` | `/payment-requests/:id`                                | `cancelPaymentRequest`     | Cancel request             |
| `POST`   | `/payment-requests/:id/bank-transfer`                  | `processBankTransfer`      | Process bank transfer      |
| `POST`   | `/payment-requests/:id/safehaven-transfer`             | `processSafeHavenTransfer` | Process SafeHaven transfer |
| `GET`    | `/payment-requests/:id/transfer-status/:transactionId` | `checkTransferStatus`      | Check transfer status      |
| `POST`   | `/payment-requests/:id/refund`                         | `processRefund`            | Process refund             |

**Controller:** [payment-requests.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/payment-requests/controllers/payment-requests.controller.ts)
**Service:** [payment-requests.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/payment-requests/services/payment-requests.service.ts)

---

### 3.8 Webhook Module (~1 endpoint)

> **Source:** `src/app/webhook/` (8 files)

| Method | Route              | Handler                            | Description              |
| ------ | ------------------ | ---------------------------------- | ------------------------ |
| `POST` | `/webhook/:driver` | `WebhookController.processWebhook` | Process provider webhook |

**Controller:** [webhook.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/webhook/controllers/webhook.controller.ts)
**Service:** [webhook.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/webhook/services/webhook.service.ts)

---

## 🟢 Phase 4 — Admin, KYC & Provider Management

### 4.1 KYC Module (~18 endpoints)

> **Source:** `src/app/master/kyc/` (inside master module)

| Method   | Route                         | Handler                               | Description               |
| -------- | ----------------------------- | ------------------------------------- | ------------------------- |
| `GET`    | `/kyc/my-tier`                | `KYCController.getMyTier`             | Get current user KYC tier |
| `GET`    | `/kyc/my-documents`           | `KYCController.getMyDocuments`        | Get user's KYC docs       |
| `GET`    | `/kyc/pending`                | `KYCController.getPendingDocuments`   | Pending docs (admin)      |
| `GET`    | `/kyc/approved`               | `KYCController.getApprovedDocuments`  | Approved docs (admin)     |
| `GET`    | `/kyc/rejected`               | `KYCController.getRejectedDocuments`  | Rejected docs (admin)     |
| `GET`    | `/kyc/:documentId`            | `KYCController.getDocument`           | Get document by ID        |
| `POST`   | `/kyc/upload`                 | `KYCController.uploadDocument`        | Upload KYC document       |
| `PATCH`  | `/kyc/:documentId/verify`     | `KYCController.verifyDocument`        | Verify document (admin)   |
| `PATCH`  | `/kyc/:documentId/reject`     | `KYCController.rejectDocument`        | Reject document (admin)   |
| `GET`    | `/kyc/user/:userId`           | `KYCController.getUserDocuments`      | Get user docs (admin)     |
| `DELETE` | `/kyc/:documentId`            | `KYCController.deleteDocument`        | Delete document           |
| `POST`   | `/kyc/tiers`                  | `KYCController.createTier`            | Create KYC tier (admin)   |
| `PATCH`  | `/kyc/tiers/:tierId`          | `KYCController.updateTier`            | Update tier (admin)       |
| `GET`    | `/kyc/tiers`                  | `KYCController.getAllTiers`           | Get all tiers             |
| `GET`    | `/kyc/tiers/:tierId`          | `KYCController.getTierById`           | Get tier by ID            |
| `GET`    | `/kyc/tiers/:tierLevel/check` | `KYCController.checkTierRequirements` | Check tier requirements   |
| `POST`   | `/kyc/upgrade/tier1`          | `KYCController.upgradeToTier1`        | Upgrade to Tier 1         |
| `POST`   | `/kyc/upgrade/tier2`          | `KYCController.upgradeToTier2`        | Upgrade to Tier 2         |

**Controller:** [kyc.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/controllers/kyc.controller.ts)
**Services:**

- [kyc.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/services/kyc.service.ts)
- [kyc-tier.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/services/kyc-tier.service.ts)
- [file-upload.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/services/file-upload.service.ts)
- [tier.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/services/tier.service.ts)

---

### 4.2 Tier Module (~4 endpoints)

> **Source:** `src/app/master/kyc/controllers/tier.controller.ts`

| Method | Route                                  | Handler                                | Description        |
| ------ | -------------------------------------- | -------------------------------------- | ------------------ |
| `GET`  | `/tiers/current`                       | `TierController.getCurrentTier`        | Get current tier   |
| `GET`  | `/tiers/requirements/:tierLevel`       | `TierController.getTierRequirements`   | Tier requirements  |
| `POST` | `/tiers/upgrade`                       | `TierController.requestTierUpgrade`    | Request upgrade    |
| `GET`  | `/tiers/check-requirements/:tierLevel` | `TierController.checkTierRequirements` | Check requirements |

**Controller:** [tier.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/kyc/controllers/tier.controller.ts)

---

### 4.3 SafeHaven Auth Module (~6 endpoints)

> **Source:** `src/app/master/safehaven/`

| Method | Route                       | Handler                     | Description           |
| ------ | --------------------------- | --------------------------- | --------------------- |
| `POST` | `/safehaven/auth/token`     | `generateAccessToken`       | Generate access token |
| `POST` | `/safehaven/auth/refresh`   | `refreshSystemToken`        | Refresh system token  |
| `POST` | `/safehaven/auth/authorize` | `generateAuthorizationUrl`  | Generate auth URL     |
| `POST` | `/safehaven/auth/exchange`  | `exchangeAuthorizationCode` | Exchange auth code    |
| `GET`  | `/safehaven/auth/status`    | `getAuthorizationStatus`    | Get auth status       |
| `POST` | `/safehaven/auth/clear`     | `clearAuthorizationFlow`    | Clear auth flow       |

**Controller:** [safehaven-auth.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/safehaven/safehaven-auth.controller.ts)
**Services:**

- [safehaven-auth.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/safehaven/safehaven-auth.service.ts)
- [safehaven-token-manager.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/safehaven/safehaven-token-manager.service.ts)

---

### 4.4 SafeHaven Transfer Module (~6 endpoints)

> **Source:** `src/app/master/controllers/safehaven-transfer.controller.ts`

| Method | Route                                        | Handler                    | Description          |
| ------ | -------------------------------------------- | -------------------------- | -------------------- |
| `GET`  | `/safehaven/transfers/banks`                 | `getBanks`                 | List banks           |
| `POST` | `/safehaven/transfers/verify-account`        | `verifyAccount`            | Account name enquiry |
| `POST` | `/safehaven/transfers/transfer`              | `transferFunds`            | Initiate transfer    |
| `GET`  | `/safehaven/transfers/:transactionId/status` | `checkTransferStatus`      | Check status         |
| `GET`  | `/safehaven/transfers/history`               | `getTransferHistory`       | Transfer history     |
| `POST` | `/safehaven/transfers/:transactionId/check`  | `manuallyCheckTransaction` | Manual status check  |

**Controller:** [safehaven-transfer.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/controllers/safehaven-transfer.controller.ts)
**Services:**

- [safehaven-transfer.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/services/safehaven-transfer.service.ts)
- [safehaven-transfer-status-checker.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/services/safehaven-transfer-status-checker.service.ts)

---

### 4.5 System Config Module (~4 endpoints across 2 controllers)

> **Source:** `src/app/system-config/` + `src/app/master/controllers/config.controller.ts`

| Method | Route            | Handler                                       | Description           |
| ------ | ---------------- | --------------------------------------------- | --------------------- |
| `GET`  | `/configuration` | `ConfigurationController.getConfiguration`    | Get system config     |
| `POST` | `/configuration` | `ConfigurationController.updateConfiguration` | Update config         |
| `GET`  | `/config`        | `ConfigurationController.getConfiguration`    | Get config (admin)    |
| `PUT`  | `/config`        | `ConfigurationController.updateConfiguration` | Update config (admin) |

**Controllers:**

- [system-config/config.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/system-config/controllers/config.controller.ts)
- [master/config.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/controllers/config.controller.ts)

**Services:**

- [system-config/config.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/system-config/services/config.service.ts)
- [master/config.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/services/config.service.ts)

---

### 4.6 Storage Module (~4 endpoints)

> **Source:** `src/app/master/storage/`

| Method   | Route                                   | Handler                              | Description       |
| -------- | --------------------------------------- | ------------------------------------ | ----------------- |
| `POST`   | `/storage/upload`                       | `StorageController.uploadFile`       | Upload file to S3 |
| `GET`    | `/storage/download`                     | `StorageController.getDownloadUrl`   | Get download URL  |
| `DELETE` | `/storage/:fileId`                      | `StorageController.deleteFile`       | Delete file       |
| `GET`    | `/storage/entity/:entityType/:entityId` | `StorageController.getFilesByEntity` | Get entity files  |

**Controller:** [storage.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/storage/controllers/storage.controller.ts)
**Service:** [s3-storage.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/master/storage/services/s3-storage.service.ts)

---

### 4.7 Health Check Module (~4 endpoints)

> **Source:** `src/app/health-check/` (4 files)

| Method | Route                     | Handler                 | Description                  |
| ------ | ------------------------- | ----------------------- | ---------------------------- |
| `GET`  | `/health/check`           | `checkHealth`           | Public health check          |
| `GET`  | `/health`                 | `getAllProvidersHealth` | All providers health (admin) |
| `GET`  | `/health/:provider`       | `getProviderHealth`     | Provider health (admin)      |
| `POST` | `/health/:provider/check` | `forceHealthCheck`      | Force health check (admin)   |

**Controller:** [health-check.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/health-check/controllers/health-check.controller.ts)
**Service:** [health-check.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/health-check/services/health-check.service.ts)

---

### 4.8 Provider Router & Health Modules

> **Source:** `src/app/provider-router/` (4 files) + `src/app/provider-health/` (5 files)

| Method | Route                                        | Handler               | Description             |
| ------ | -------------------------------------------- | --------------------- | ----------------------- |
| `GET`  | `/api/master/providers/:providerName/health` | `checkProviderHealth` | Provider health (admin) |

**Services:**

- [provider-router.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/provider-router/services/provider-router.service.ts)
- [provider-router-facade.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/provider-router/services/provider-router-facade.service.ts)
- [provider-health.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/provider-health/services/provider-health.service.ts)
- [provider-health-tracker.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/provider-health/services/provider-health-tracker.service.ts)

---

## 🔵 Phase 5 — Auxiliary Features

### 5.1 System Audit Module (~5 endpoints)

> **Source:** `src/app/audit/` (14 files)

| Method | Route                            | Handler        | Description              |
| ------ | -------------------------------- | -------------- | ------------------------ |
| `POST` | `/system-audit`                  | `create`       | Create audit log (admin) |
| `GET`  | `/system-audit`                  | `findAll`      | List audit logs (admin)  |
| `GET`  | `/system-audit/:id`              | `findById`     | Get audit log            |
| `GET`  | `/system-audit/entity/:type/:id` | `findByEntity` | Audit by entity          |
| `GET`  | `/system-audit/user/:userId`     | `findByUser`   | Audit by user            |

**Controller:** [system-audit.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/audit/controllers/system-audit.controller.ts)
**Service:** [system-audit.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/audit/services/system-audit.service.ts)

---

### 5.2 User Activity Module (~5 endpoints)

> **Source:** `src/app/audit/`

| Method   | Route                                | Handler                  | Description             |
| -------- | ------------------------------------ | ------------------------ | ----------------------- |
| `POST`   | `/user-activity`                     | `createActivity`         | Create activity record  |
| `GET`    | `/user-activity`                     | `getUserActivities`      | List activities (admin) |
| `GET`    | `/user-activity/user/:userId`        | `getUserActivityHistory` | User history            |
| `GET`    | `/user-activity/user/:userId/recent` | `getRecentActivities`    | Recent activities       |
| `DELETE` | `/user-activity/cleanup`             | `deleteOldActivities`    | Clean up old activities |

**Controller:** [user-activity.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/audit/controllers/user-activity.controller.ts)
**Service:** [user-activity.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/audit/services/user-activity.service.ts)

---

### 5.3 Onboarding Analytics Module (~3 endpoints)

> **Source:** `src/app/analytics/` (5 files)

| Method | Route                              | Handler                  | Description                 |
| ------ | ---------------------------------- | ------------------------ | --------------------------- |
| `POST` | `/onboarding-analytics`            | `create`                 | Create onboarding analytics |
| `GET`  | `/onboarding-analytics/me`         | `getMyAnalytics`         | Get my analytics            |
| `GET`  | `/onboarding-analytics/aggregated` | `getAggregatedAnalytics` | Aggregated data (admin)     |

**Controller:** [onboarding-analytics.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/analytics/controllers/onboarding-analytics.controller.ts)
**Service:** [onboarding-analytics.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/analytics/services/onboarding-analytics.service.ts)

---

### 5.4 Payment Assistants Module (~10 endpoints)

> **Source:** `src/app/payment-assistants/` (17 files)

| Method | Route                                                               | Handler                              | Description          |
| ------ | ------------------------------------------------------------------- | ------------------------------------ | -------------------- |
| `GET`  | `/payment-assistant/dashboard`                                      | `getDashboardSummary`                | Dashboard summary    |
| `GET`  | `/payment-assistant/payment-requests`                               | `getAssignedPaymentRequests`         | Assigned requests    |
| `POST` | `/payment-assistant/verify-bank-transfer`                           | `verifyBankTransfer`                 | Verify bank transfer |
| `POST` | `/payment-assistant/batch-verify`                                   | `batchVerifyBankTransfers`           | Batch verify         |
| `POST` | `/payment-assistant/:id/service-provider-payment`                   | `recordServiceProviderPayment`       | Record payment       |
| `GET`  | `/payment-assistant/verification-history`                           | `getTransferVerificationHistory`     | Verification history |
| `GET`  | `/payment-assistant/service-provider-payments`                      | `getServiceProviderPaymentHistory`   | Payment history      |
| `PUT`  | `/payment-assistant/:id/service-provider-payment/:paymentId/status` | `updateServiceProviderPaymentStatus` | Update status        |
| `GET`  | `/payment-assistant/:id/service-provider-payments`                  | `getServiceProviderPayments`         | Get payments         |
| `GET`  | `/payment-assistant/analytics`                                      | `getAnalytics`                       | Analytics            |

**Controller:** [payment-assistant-dashboard.controller.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/payment-assistants/controllers/payment-assistant-dashboard.controller.ts)
**Services:**

- [payment-assistant-dashboard.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/payment-assistants/services/payment-assistant-dashboard.service.ts)
- [payment-assistant-assignment.service.ts](file:///c:/Users/OLATILEWA/Documents/dev/bridgepay/bridgepay-backend/src/app/payment-assistants/services/payment-assistant-assignment.service.ts)

---

## Summary

| Phase      | Modules                                                                              | Endpoints          | Priority    |
| ---------- | ------------------------------------------------------------------------------------ | ------------------ | ----------- |
| ⚪ Phase 0 | Coding standards, utility foundations, pagination strategy                           | —                  | ✅ **DONE** |
| 🔴 Phase 1 | Foundation (common, config, database, templates, modules)                            | 0 (internal)       | ✅ **DONE** |
| 🟠 Phase 2 | Auth, Users, Wallets                                                                 | ~22                | **HIGH**    |
| 🟡 Phase 3 | Transactions, Transfer, Cards, Exchange, Fees, Currencies, Payment Requests, Webhook | ~43                | **HIGH**    |
| 🟢 Phase 4 | KYC, Tiers, SafeHaven, Config, Storage, Health, Providers                            | ~46                | **MEDIUM**  |
| 🔵 Phase 5 | Audit, Activity, Analytics, Payment Assistants                                       | ~23                | **LOW**     |
| **Total**  | **25 controllers, 40 services**                                                      | **~134 endpoints** |             |
