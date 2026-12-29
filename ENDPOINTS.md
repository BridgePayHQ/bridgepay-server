# BridgePay API Documentation

This document provides a comprehensive and structured list of all available API endpoints in the BridgePay server.

**Over a KYC tier limit** (transfers, bills, donations): the error has `data.code` `6003` (TIER_LIMIT_EXCEEDED) and `data.details` `{ "limit": "single" | "daily", "current_tier": 1, "next_tier": 2 }`. `next_tier` is the tier to upgrade to (`null` at the top). The personal apps use it to show a "Limit reached" dialog whose **Upgrade Now** button opens that tier's KYC document upload. Transfers return `403`; bills and donations `400`.

**Refunds in the transaction history**: when a payment the user saw processing (bank or book transfer, bill, gift) fails or is reversed, its own row reads `failed` / `reversed` and a separate row records the money coming back: `type` `refund`, `mode` `CREDIT`, `status` `refunded`, reference `RFD-<original reference>`, with `meta.refund_of`, `meta.refund_of_reference`, `meta.refund_of_type` and `meta.refund_reason` (bills also carry `meta.refund_bill` and the provider fields for the logo). One per payment. It is history only (the balance follows SafeHaven) and never counted as income. `GET` transactions accept `status=refunded`.

---

## 🟢 1. General

### 1.1 Health Check

Check the operational status of the BridgePay API.

- **URL**: `/`
- **Method**: `GET`
- **Auth Required**: No
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "BridgePay API Service is healthy",
      "data": {
        "status": "success",
        "message": "BridgePay API is running",
        "timestamp": "2026-05-14T14:00:00.000Z",
        "_links": {
          "registration": { "href": "/api/v1/auth/register", "method": "POST" },
          "login": { "href": "/api/v1/auth/login/check", "method": "POST" }
        }
      }
    }
    ```

### 1.2 Storage: Upload File

Upload a file (Image/PDF) to secure S3 storage.

- **URL**: `/storage/upload`
- **Method**: `POST`
- **Auth Required**: No (Gateway)
- **Request Body**: `multipart/form-data` (field: `file`)
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "File uploaded successfully",
      "data": {
        "url": "https://s3.amazonaws.com/...",
        "key": "uploads/abc123.png",
        "size": 102400,
        "original_name": "profile.png",
        "mime_type": "image/png"
      }
    }
    ```

### 1.3 Storage: Get File URL

Generate a temporary pre-signed URL for an existing S3 object.

- **URL**: `/storage/file-url`
- **Method**: `GET`
- **Auth Required**: No (Gateway)
- **Query Params**: `key=uploads/abc123.png`
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "File URL generated successfully",
      "data": {
        "url": "https://s3.amazonaws.com/...long-signed-url...",
        "key": "uploads/abc123.png"
      }
    }
    ```

### 1.4 Webhooks: SafeHaven

Receiver for SafeHaven event notifications.

- **URL**: `/webhooks/safehaven`
- **Method**: `POST`
- **Auth Required**: Shared Secret (`x-ibs-signature` header)
- **Success Response**:
  - **Code**: 200 OK
- **The balance never comes from a webhook's amount** (`WALLET_BALANCE_MODEL.md`). Every webhook that names a user's sub-account (credit or debit, including internal transfers such as fee sweeps `BPT-SWP-`, penalty sweeps `BPT-SVP-`, commissions `BPT-COM-`, payment requests `BPT-PR-`, refunds `BPT-REF-`) makes the server read that sub-account's balance from SafeHaven (`getAccount`) and copy it into `wallet.master_balance`; the available balance is recomputed from it. A forged webhook therefore changes nothing. With `SAFEHAVEN_MOCK_ENABLED` (never in production) there is no SafeHaven balance, so a credit webhook adds its amount to master (once per reference).
- **Credits: the history row and notification** ("Wallet Credited", `wallet.credited`) wait for SafeHaven's statement. The claim is held (`consumer_pending_credits`) and the `CREDIT` row is written only once the statement shows it, for the statement's amount less SafeHaven's fee. Usually immediate; otherwise checked again after 1, 2, 5, 10, 15, 30 minutes and then hourly for 24 hours, then left `unconfirmed` (no row) for operations. A forged credit gets no row. Skipped only when SafeHaven is mocked.
- **Outside debits** (SafeHaven's own charges, no matching BridgePay transaction): master is synced from SafeHaven and a COMPLETED `DEBIT` row recorded. If that leaves the available balance below zero (SafeHaven now holds less than the user's savings + holds + fees owed) the row gets `meta.overdrawn: true` and `meta.shortfall_kobo`, and operations are alerted; the apps show 0.
- **In-app gifts** (`BPD-`) are settled by giving recovery (status query), not by the debit webhook.
- **Consumer transfers** (`BPT-DR-`): a debit webhook saying `Completed` or `Failed`/`Reversed`/`Cancelled` is checked with SafeHaven's status query before the held transfer is captured or released; the webhook alone never settles it. Other statuses (`Created`, `Processing`) change nothing but the sync.
- **Money back from the user's own transfer** (a credit to the sender carrying the transfer's reference, `reversalReference` or session id) reaches the balance only through the sync. While the transfer is held, the transfer is checked with SafeHaven and, if it failed, released once; that credit then gets no history row (`duplicate`: the user was already told the money is available again). Money back from a transfer already `completed` gets its row after the statement check.

---

## 👤 2. User

### 2.1 Auth: Check Identity

Verify if an email or mobile number exists in the database.

- **URL**: `/auth/login/check`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "identity": "user@example.com" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Email Checked for Login",
    "data": {
      "exists": true,
      "_links": {
        "next": { "href": "/api/v1/auth/login/authenticate", "method": "POST" }
      }
    }
  }
  ```

### 2.2 Auth: Authenticate

Verify password and check if the user has a transaction PIN set up.

- **URL**: `/auth/login/authenticate`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "identity": "user@example.com", "password": "yourpassword" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Account authenticated",
    "data": {
      "hasPin": true
    }
  }
  ```

### 2.3 Auth: Verify Login (PIN / OTP)

#### Request Login OTP
Request a 6-digit Email OTP for verification (used as a fallback if PIN is not set).
- **URL**: `/auth/login/request-otp`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "identity": "user@example.com", "password": "yourpassword" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Verification code sent to your email",
    "data": null
  }
  ```

#### Verify Login
Finalize login and receive JWT by verifying the password alongside either the Transaction PIN or Email OTP.
- **URL**: `/auth/login/verify`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { 
    "identity": "user@example.com", 
    "password": "yourpassword", 
    "method": "pin", 
    "code": "1234" 
  }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Login successful",
    "data": {
      "accessToken": "ey...",
      "user": { "id": "...", "email": "..." }
    }
  }
  ```

### 2.3a Auth: Fingerprint / Face ID Sign-in (mobile)

The phone keeps a server-issued secret in its keychain, readable only after the OS biometric check. The server stores only its SHA-256. Each sign-in replaces the secret, so a copied one works once. A wrong secret switches the credential off. A password reset or change switches off every phone's credential. At most 3 phones per person; enabling a 4th switches off the oldest.

- **Enable**: `POST /auth/biometric/enable` (JWT), body `{ "device_name"?: "iPhone 15" }` (≤80) → `{ "credential_id", "secret" }`. Call right after a sign-in; the secret is shown once. Sends a security notification. 5 a minute.
- **Sign in**: `POST /auth/biometric/login` (public), body `{ "credential_id", "secret" }` (`secret` is 64 hex characters) → same as Verify Login (`accessToken`, `user`, refresh-token cookie) plus `"biometric": { "credential_id", "secret" }`; store the new secret. Replaces password + PIN/OTP. `401 INVALID_CREDENTIALS` when the credential is unknown, switched off or the secret is wrong; `ACCOUNT_DISABLED` for a deactivated, suspended or inactive account. 10 a minute.
- **Disable**: `POST /auth/biometric/disable` (public), body `{ "credential_id", "secret" }` → `null`. The phone's current secret is required, so knowing an id is not enough to switch off someone's Face ID sign-in; a wrong secret changes nothing (still `null`). Used by "Not you? Switch account" and the settings toggle. 10 a minute.

### 2.4 Auth: Refresh Token

Silent refresh of access tokens using HTTP-Only refresh cookie. Sets new cookie automatically.

- **URL**: `/auth/token/refresh`
- **Method**: `POST`
- **Auth Required**: No (Uses `refresh_token` HTTP-Only Cookie)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Token refreshed successfully",
      "data": {
        "accessToken": "ey..."
      }
    }
    ```

### 2.5 Auth: Logout

Revoke active session and clear the `refresh_token` HTTP-Only cookie.

- **URL**: `/auth/logout`
- **Method**: `POST`
- **Auth Required**: No (Uses `refresh_token` HTTP-Only Cookie)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Logout successful",
      "data": null
    }
    ```

### 2.6 Register: Initiate

Start registration flow with email OTP.

- **URL**: `/auth/register`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "newuser@example.com", "referral_code": "bp3x9k" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Registration initiated. OTP sent to your email address.",
    "data": null
  }
  ```

### 2.7 Register: Verify Email

Verify email OTP to get a `sessionToken`.

- **URL**: `/auth/register/verify-email`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "newuser@example.com", "otp": "123456" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Email verified successfully",
    "data": { "sessionToken": "ey..." }
  }
  ```

### 2.8 Register: Submit Identity

Provide BVN/NIN. Triggers SafeHaven OTP to the phone linked to the identity. Always creates a personal account; businesses sign up in the BridgePay Business app.

- **URL**: `/auth/register/identity`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  {
    "identity_type": "BVN",
    "identity_number": "12345678901",
    "dob": "1990-01-01"
  }
  ```
  | Field | Type | Values | Required |
  |---|---|---|---|
  | `identity_type` | string | `BVN`, `NIN` | Yes |
  | `identity_number` | string | 11-digit number | Yes |
  | `dob` | string | YYYY-MM-DD | Yes |
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Identity submitted — OTP sent to your registered phone number"
  }
  ```

### 2.9 Register: Verify Identity OTP

Verify the OTP sent to the phone linked to identity.

- **URL**: `/auth/register/identity/verify`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  { "otp": "123456" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Identity verified successfully"
  }
  ```

### 2.10 Register: Preview Identity

Returns confirmed name and DOB.

- **URL**: `/auth/register/identity/preview`
- **Method**: `GET`
- **Auth Required**: Yes (Session Token)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": { "firstName": "John", "lastName": "Doe", "dob": "1990-01-01" }
  }
  ```

### 2.11 Register: Complete

Set password and finalize registration.

- **URL**: `/auth/register/complete`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  { "password": "newpassword123" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Account created successfully. Welcome to BridgePay!",
    "data": { "accessToken": "ey...", "user": { ... } }
  }
  ```

### 2.12 Profile: Get Full Profile

Retrieve all personal and account details.

- **URL**: `/users/profile`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "id": "ULID",
      "email": "user@example.com",
      "username": "olatilewa",
      "firstname": "John",
      "lastname": "Doe",
      "phone": "+23480...",
      "tier": 1,
      "is_verified": true
    }
  }
  ```

### 2.13 Profile: Dashboard Data

Retrieve balance and core metadata.

- **URL**: `/users/dashboard`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "user": {
        "username": "olatilewa",
        "firstname": "John",
        "lastname": "Doe"
      },
      "naira_balance": 5000.5,
      "usd_equivalent": 3.33,
      "lock_balance": 20000,
      "master_balance": 25000.5,
      "balance_synced_at": "2026-11-10T09:30:00.000Z",
      "account": {
        "account_number": "0123456789",
        "account_name": "John Doe",
        "bank_name": "SafeHaven",
        "status": "Active",
        "can_debit": true,
        "can_credit": true
      }
    }
  }
  ```
- **Fields** (`WALLET_BALANCE_MODEL.md`):
  - `naira_balance`: the **available** balance, `max(0, master − saved − held − owed)`: what the user can spend now. Never above what SafeHaven holds for them.
  - `usd_equivalent`: `naira_balance` at the manual USD rate.
  - `lock_balance`: Σ savings goals (`saved_kobo`), not spendable.
  - `master_balance`: everything in the user's SafeHaven sub-account, as last synced (`null` for a wallet not yet on the ledger model). Includes savings, payments held while SafeHaven confirms them and BridgePay fees not yet swept.
  - `balance_synced_at`: when SafeHaven was last read. The dashboard reads SafeHaven at most every 15 seconds per user; in between (or if SafeHaven can't be read) it shows the last synced figures.
  - `account.status`, `can_debit`, `can_credit`: from the last SafeHaven read.

### 2.14 Profile: Update Employment

Update user employment status.

- **URL**: `/users/profile`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "employment_status": "EMPLOYED" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Profile updated successfully" }
  ```

### 2.15 Profile: Update Username

Set or update unique username.

- **URL**: `/users/username`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "username": "new_user_123" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Username updated successfully" }
  ```

### 2.16 Profile: Update Address

Set residential address for KYC Tier 2.

- **URL**: `/users/address`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body** — codes from the place lists (`GET /locations`), or names (older apps); every part is checked against the lists:
  ```json
  {
    "country_code": "NG",
    "state_code": "NG-LA",
    "lga_code": "NG-LA-ALIMOSHO",
    "city_code": "NG-LA-ALIMOSHO-EGBE-IDIMU",
    "street": "9, Gafaru Banire street"
  }
  ```
  - Where a level has no list (a city outside Lagos, a district outside Nigeria, or "Other"), send the typed name instead: `"city": "Bodija"`, `"lga": "Accra Metropolitan"`.
  - Names are matched however they are typed ("LAGOS STATE", "alimosho lga", "Abuja" for the FCT). A state, and in Nigeria an LGA, must be from the lists.
- **Errors**: `400` with `data.details.validationErrors` keyed by field (`country`, `state`, `lga`, `city`, `street`), each a list of messages in the country's own words ("Choose your LGA from the list.").
- **Success Response**: the stored address, with `formatted`:
  ```json
  {
    "status": "success",
    "data": {
      "street": "9, Gafaru Banire street", "city": "Egbe/Idimu", "lga": "Alimosho", "state": "Lagos", "country": "Nigeria",
      "country_code": "NG", "state_code": "NG-LA", "lga_code": "NG-LA-ALIMOSHO", "city_code": "NG-LA-ALIMOSHO-EGBE-IDIMU",
      "needs_confirmation": false,
      "formatted": "9, Gafaru Banire street, Egbe/Idimu, Alimosho, Lagos, Nigeria"
    }
  }
  ```
- `GET /users/profile` returns the same `address` object. `needs_confirmation: true` marks an address saved before the lists (or from BVN records) that could not be fully matched: the apps ask the customer to confirm it.

### 2.16a Locations (public)

The places behind every address form. No auth; cached for a day.

- `GET /locations/countries` → `[{ code, name, labels: { state, lga, city }, is_default }]`. Nigeria (default; State / LGA / City / LCDA), Ghana (Region / District), Kenya (County / Sub-county), Egypt (Governorate / City / Markaz).
- `GET /locations/countries/:code` → `{ code, name, labels, states: [{ code, name, lgas: [{ code, name, cities: [{ code, name }] | null }] | null }] }`. Nigeria: 37 states (ISO 3166-2 codes), the 774 LGAs, and for Lagos each LGA's LCDAs (plus the LGA itself) as cities. `null` = no list for that level: the form shows a text box.
- Data: `src/app/locations/places.data.ts` (generated from country-state-city and nigerian-states-and-lgas, checked against the official counts). Rules: `address-places.ts`. Addresses saved before the lists are matched on start-up (`address-normalisation.migration.ts`); what can't be matched is flagged `needs_confirmation`.

### 2.17 Transactions: Recent

Get 10 most recent transactions.

- **URL**: `/users/recent-transactions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": [{ "amount": 5000, "type": "bank-transfer", "status": "completed" }]
  }
  ```

### 2.18 Transactions: Filtered

Paginated list with filters.

- **URL**: `/users/transactions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Query Params**: `page`, `limit`, `type`, `category`, `status`, `currency`, `from`, `to` (YYYY-MM-DD, `to` inclusive)
- **`category`** (overrides `type`):
  - `bank_transfer`: bank-transfer + book-transfer
  - `payment_request`: payment-request
  - `bills`: every bill-payment
  - `airtime`, `data`, `electricity`, `cable`: bill-payment of that kind (`meta.bill_type`)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": { "transactions": [ ... ], "meta": { "totalDocs": 45, "totalPages": 3 } }
  }
  ```

### 2.19 Transactions: Metrics

Retrieve inflows and outflows statistics for the authenticated user, optionally filtered.

- **URL**: `/users/transactions/metrics`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Query Params**: `category` (same values as the list), `from`, `to`. Counts completed transactions only; savings moves are excluded.
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "data": {
        "inflow": 1500000,
        "outflow": 520000
      }
    }
    ```

### 2.20 Transactions: Details

Retrieve complete details for a specific transaction by ID.

- **URL**: `/users/transactions/:id`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **URL Params**: `:id` (Transaction ObjectId)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transaction retrieved successfully",
      "data": {
        "_id": "603d2b...",
        "amount": 500000,
        "type": "bank-transfer",
        "status": "completed",
        "reference": "BP-123456789",
        "remark": "Lunch payment",
        "createdAt": "2026-05-14T12:00:00.000Z"
      }
    }
    ```

### 2.21 Transfers: Banks

Get list of supported banks.

- **URL**: `/transfers/banks`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": [
      { "_id": "...", "name": "GTBank", "bankCode": "000013", "code": "000013", "logo_url": "/public/bank-logos/guaranty-trust-bank.png" }
    ]
  }
  ```
  `logo_url` is a path on this server (prefix it with the server origin, not `/api/v1`), or `null` when no logo is known; the app then shows the bank's initial. Same logos as `GET /merchant/transfers/banks` (see `src/app/merchants/bank-logos.ts`).

### 2.22 Transfers: Resolve Recipient

Lookup account details before transfer.

- **URL**: `/transfers/resolve`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "identifier": "0123456789", "bank_code": "000013" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "user_id": null,
      "name": "JOHN DOE",
      "username": null,
      "account_number": "0123456789",
      "bank_name": "Access Bank",
      "bank_code": "000013",
      "session_id": "…",
      "avatar_url": null
    }
  }
  ```
- Without `bank_code` it's a BridgePay (book) transfer resolved by account number, username, email or phone: `user_id`, `username` (`@handle`) and `bank_name: "BridgePay"` are set, `session_id` is null, and `avatar_url` is a freshly signed link to the recipient's profile picture, or null when they have none (show the BridgePay logo then). Bank recipients always have `avatar_url: null`.

### 2.22.1 Transfers: Bank Suggestions

Find banks that hold a 10-digit account number. Checks at most 8 likely banks
through name enquiry. Account names are not returned: call
`/transfers/resolve` for the bank the user picks. `verified` is `false` when the
check could not finish or the user's hourly limit (20 new numbers) was reached.

- **URL**: `/transfers/bank-suggestions`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Rate Limit**: 10 requests per minute
- **Request Body**:
  ```json
  { "account_number": "0123456789" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "banks": [{ "name": "GTBank", "bank_code": "000013" }],
      "verified": true
    }
  }
  ```

### 2.23 Transfers: Initiate

Start an idempotent transfer.

- **URL**: `/transfers/initiate`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Headers**: `X-Idempotency-Key` (UUID)
- **Request Body**:
  ```json
  { "identifier": "john@example.com", "amount": 500, "remark": "Lunch" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Transfer initiated successfully",
    "data": { "_id": "TRANS_ID_123" }
  }
  ```
- **Errors**: `INSUFFICIENT_FUNDS` 5002 when the wallet (the available balance; savings are never counted) can't cover `amount + BridgePay fee + estimated SafeHaven charge`, with `details: { available_kobo, shortfall_kobo, flexible_saved_kobo }` (same as confirm), so the app can offer "Move ₦X from Flexible and send".

### 2.24 Transfers: Confirm

Finalize transfer with PIN.

- **URL**: `/transfers/confirm`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Query Params**: `transaction_id=TRANS_ID_123`
- **Request Body**:
  ```json
  { "pin": "1234" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Transfer completed successfully" }
  ```
- **Notes** (Phase 0, Nov 2026):
  - Confirm first reads the sender's SafeHaven balance (live sync), then **holds** `amount + BridgePay fee + estimated SafeHaven charge` (₦10.75 / ₦16.13 for bank transfers, ₦0 for book transfers) in one guarded update, so two transfers at once can never both pass when only one fits. A short available balance → `INSUFFICIENT_FUNDS` with `{ available_kobo, shortfall_kobo, flexible_saved_kobo }`, and the transfer stays `pending`. If SafeHaven can't be read and the balance wasn't synced in the last 10 minutes → 503 `PROVIDER_UNAVAILABLE`.
  - When SafeHaven confirms, the hold is **captured**: master drops by the amount plus SafeHaven's real charge (from its answer), and the BridgePay fee is owed until swept. A charge above the estimate lowers the available balance by the difference (it really left SafeHaven).
  - `data.status` can be `processing`: SafeHaven answered "Pending", or gave no definite answer (timeout / dropped connection / 5xx). The money **stays held**; the transfer is settled by SafeHaven's status query (recovery job, every minute with backoff, or straight after a debit webhook), and the user is notified. Only a definite failure **releases** the hold (the money was never taken off master, so nothing is "refunded"). Confirming again while it is held returns 409 `IDEMPOTENCY_CONFLICT`.
  - Book transfers update the recipient only once SafeHaven confirms, after writing their `BPT-CR-…` record; the recipient's balance is then synced from SafeHaven.
  - A transfer that is sent (`completed` or `processing`) saves its recipient as a beneficiary (Recents). Best effort: it never fails the transfer.

### 2.24a Transfers: Beneficiaries (Recents & Favourites)

Every sent transfer saves its recipient, one per kind + bank + account number. The account is still confirmed by name enquiry on every transfer: to send again, pass `identifier` (and `bank_code` for `bank`) to **Resolve Recipient**.

- **List** `GET /beneficiaries?kind=bridgepay|bank&tab=recents|favourites&q=&limit=50` → `[ { "id", "kind", "identifier", "account_number", "account_name", "bank_code", "bank_name", "logo_url", "recipient_username", "avatar_url", "is_favourite", "last_sent_at", "transfer_count" } ]`. `recents` (default) is newest transfer first; `favourites` is newest favourite first. `q` matches name, account number, username or bank. `logo_url` is a bank logo path on this server (bank only); `avatar_url` is a fresh signed URL of a BridgePay recipient's photo, or null. `limit` max 100.
- **Favourite a transfer's recipient** `POST /beneficiaries/favourites` with `{ "transaction_id", "is_favourite": true }` → `{ "id", "is_favourite" }`. For the success screen; 404 if the transaction isn't the caller's transfer.
- **Favourite / unfavourite** `PATCH /beneficiaries/:id/favourite` with `{ "is_favourite": boolean }` → `{ "id", "is_favourite" }`.
- **Remove** `DELETE /beneficiaries/:id` → `{ "removed": true }`. Sending to the account again saves it again.

### 2.25 Security: Forgot Password

Initiate password reset.

- **URL**: `/auth/password/forgot`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "user@example.com" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "If your email is registered, you will receive an OTP"
  }
  ```

### 2.26 Security: Reset Password

Reset password with OTP.

- **URL**: `/auth/password/reset`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "user@example.com", "otp": "123456", "password": "newpassword" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Password has been reset successfully" }
  ```

### 2.27 Security: Change Password

Update password while logged in.

- **URL**: `/auth/password/change`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "old_password": "old", "new_password": "new" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Password changed successfully" }
  ```

### 2.28 Security: Active Sessions

List all logged-in devices.

- **URL**: `/users/security/sessions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": [
      {
        "id": "...",
        "device": "PC",
        "ip_address": "1.2.3.4",
        "is_current": true
      }
    ]
  }
  ```

### 2.29 Security: Revoke Session

Logout a specific device.

- **URL**: `/users/security/sessions/:sessionId`
- **Method**: `DELETE`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 204 No Content

### 2.30 Security: Get Next of Kin

Retrieve next of kin details for the authenticated user.

- **URL**: `/users/security/next-of-kin`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Next of kin retrieved successfully",
    "data": {
      "_id": "...",
      "user_id": "...",
      "firstname": "Jane",
      "lastname": "Doe",
      "relationship": "Sibling",
      "phone": "08012345678",
      "email": "jane@example.com",
      "address": {
        "street": "9, Gafaru Banire street",
        "city": "Egbeda",
        "lga": "Alimosho",
        "state": "Lagos",
        "country": "Nigeria",
        "postal_code": ""
      }
    }
  }
  ```

### 2.31 Security: Update Next of Kin

Create or update next of kin details (always PATCH — upserts on first call).

- **URL**: `/users/security/next-of-kin`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body** (all fields optional):
  ```json
  {
    "firstname": "Jane",
    "lastname": "Doe",
    "relationship": "Sibling",
    "phone": "08012345678",
    "email": "jane@example.com",
    "address": {
      "street": "9, Gafaru Banire street",
      "city": "Egbeda",
      "lga": "Alimosho",
      "state": "Lagos",
      "country": "Nigeria",
      "postal_code": "100001"
    }
  }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Next of kin updated successfully",
    "data": {
      "_id": "...",
      "user_id": "...",
      "firstname": "Jane",
      "lastname": "Doe",
      "relationship": "Sibling",
      "phone": "08012345678",
      "address": { "street": "...", "city": "...", "lga": "...", "state": "...", "country": "Nigeria" }
    }
  }
  ```

### 2.32 Security: Delete Account

User-initiated account deletion (satisfies App Store guideline 5.1.1(v) and Google Play's account-deletion policy).

Two phases:

1. **Immediately**: the account is deactivated, all refresh tokens and sessions are revoked, login is blocked, and a `deletion_scheduled_for` date is set `ACCOUNT_DELETION_GRACE_DAYS` (default 30) days out. Support can restore the account via `PATCH /admin/users/:id/activate` until that date.
2. **After the grace period**: `AccountPurgeService` (hourly cron) anonymises the user record — name, email, username, phone, DOB, gender, address, next of kin, profile picture, push tokens, TOTP secrets, transaction PIN and password are removed; the original email is released for re-registration. Transaction history, wallet/ledger entries and approved KYC documents are retained for the statutory record-keeping period. Purged accounts cannot be restored.

- **URL**: `/users/deactivate`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Your account has been closed and is scheduled for permanent deletion",
      "data": { "deletion_scheduled_for": "2026-10-23T13:05:00.000Z" }
    }
    ```

### 2.33 PIN: Create

Set the first transaction PIN. If a PIN already exists this returns `409 Conflict`; use change PIN or reset PIN to replace it.

- **URL**: `/users/pin`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "pin": "1234" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Transaction PIN created successfully" }
  ```

### 2.33-limits PIN attempt limits

Every feature that accepts a transaction PIN (transfers, giving, savings, PIN login, verify and change) shares one counter. A wrong PIN returns `403` with `code: 1002` and the attempts left. The fifth wrong PIN locks it and returns `429` with `code: 5010` and `details.retry_after_seconds`. The lock lasts 15 minutes, doubles each time up to 24 hours, and is cleared by a correct PIN after it ends or by a PIN reset. A PIN reset code is cancelled after 5 wrong tries.

### 2.33a PIN: Verify

Checks the transaction PIN without changing it. The mobile app calls this before saving the PIN behind Face ID / fingerprint for biometric payments. Limited to 5 tries a minute.

- **URL**: `/users/pin/verify`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**: `{ "pin": "1234" }`
- **Success Response**: `{ "status": "success", "message": "Transaction PIN verified", "data": null }`
- **Errors**: `401` `INVALID_CREDENTIALS` (wrong PIN), `400` `PIN_REQUIRED` (no PIN set), `429` too many tries.

### 2.34 PIN: Forgot/Reset

Initiate or complete PIN reset via email OTP.

- **URL**: `/users/pin/reset`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "otp": "123456", "new_pin": "9999" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Transaction PIN has been reset successfully"
  }
  ```

### 2.35 KYC: Tiers

Check available tiers and limits.

- **URL**: `/kyc/tiers`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "tiers": [{ "level": 1, "daily_limit": 5000000 }],
      "current_tier": 0
    }
  }
  ```

### 2.36 KYC: Submit Document

Upload document for verification.

- **URL**: `/kyc/documents`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "type": "ID_CARD",
    "files": [{ "url": "...", "key": "..." }],
    "document_number": "12345"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Document submitted successfully" }
  ```
- **Personal tier ladder** (the PRD's Individual Account table; each document approved by an admin):
  - Tier 1: BVN/NIN, phone number, date of birth, home address.
  - Tier 2: a government ID (`PASSPORT`, `VOTERS_CARD`, `DRIVERS_LICENSE`) and a proof of address (`UTILITY_BILL`).
  - Tier 3: a face photo (`SELFIE`; an ID document sent with a second file before Dec 2026 also counts) and a social media profile (`SOCIAL_MEDIA_PROFILE`).
- **Proof of address**: send `"type": "UTILITY_BILL"` with `metadata.proof_type`, one of `UTILITY_BILL`, `BANK_STATEMENT`, `RENTAL_AGREEMENT`, `PROPERTY_TAX_RECEIPT`, `GOVERNMENT_LETTER`, `OTHER`. Optional (older apps don't send it); anything else is refused with 400.
- `PATCH /kyc/documents/:id` without `metadata` or `document_number` keeps what was sent before.

### 2.37 KYC: Status

Get current KYC document submission status for the authenticated user.

- **URL**: `/kyc/status`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "KYC status retrieved successfully",
    "data": {
      "documents": [
        {
          "_id": "...",
          "user_id": "...",
          "type": "NIN",
          "status": "VERIFIED",
          "files": [{ "url": "https://...", "key": "uploads/..." }],
          "document_number": "12345678901",
          "reviewed_at": "2026-05-14T12:00:00.000Z"
        }
      ]
    }
  }
  ```

### 2.38 Notifications: List

Paginated history of alerts.

- **URL**: `/notifications`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "data": {
      "docs": [{ "title": "Credit Alert", "message": "..." }],
      "totalDocs": 10
    }
  }
  ```

### 2.39 Notifications: Mark Read

Mark a single notification as read by its ID.

- **URL**: `/notifications/:id/read`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **URL Params**: `:id` (Notification ObjectId)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Notification marked as read",
      "data": {
        "_id": "603d2b...",
        "read_at": "2026-05-14T12:00:00.000Z"
      }
    }
    ```

### 2.40 Notifications: Mark All Read

Mark all notifications as read for the authenticated user.

- **URL**: `/notifications/mark-all-read`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "All notifications marked as read",
      "data": null
    }
    ```

### 2.41 Notifications: Update Preferences

Update notification delivery preferences. All fields are optional — send only the ones you want to change.

- **URL**: `/users/notifications/preferences`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body** (all fields optional):
  ```json
  {
    "push_enabled": true,
    "email_enabled": false,
    "product_updates": true,
    "transaction_alerts": false
  }
  ```
  | Field | Type | Description |
  |---|---|---|
  | `push_enabled` | boolean | Enable/disable real-time WebSocket (push) notifications |
  | `email_enabled` | boolean | Enable/disable all email notifications |
  | `product_updates` | boolean | Enable/disable feature releases, KYC, and account event alerts |
  | `transaction_alerts` | boolean | Enable/disable credit and debit/transfer alerts |

  > **Note:** `SECURITY` notifications (login alerts, password/PIN changes) always reach the user and cannot be disabled.

- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Notification preferences updated successfully",
    "data": {
      "push_enabled": true,
      "email_enabled": false,
      "product_updates": true,
      "transaction_alerts": false
    }
  }
  ```

---

### 2.42 Notifications: Register Device Push Token

Registers this device's Expo push token so it can receive FCM push notifications. A user can be
signed in on multiple devices at once — this adds to the user's set of tokens rather than
replacing it (deduped, so re-registering the same token is a no-op).

- **URL**: `/users/fcm-token`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "fcmToken": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]"
  }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "FCM token registered successfully",
    "data": null
  }
  ```

---

### 2.43 Notifications: Remove Device Push Token

Removes this device's Expo push token (e.g. on logout), without affecting tokens registered by
the user's other devices.

- **URL**: `/users/fcm-token`
- **Method**: `DELETE`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "fcmToken": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]"
  }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "FCM token removed successfully",
    "data": null
  }
  ```

---

## 🏛️ Merchant (organisations)

> **SafeHaven webhooks for organisations are not trusted on their own.** SafeHaven documents no webhook signature, so a webhook is only a nudge. A credit to an organisation's sub-account is booked only once it appears on that sub-account's SafeHaven statement (`GET /accounts/:id/statement`, matched by session id, payment reference, transaction id or narration part), for the statement's amount; until then it is a pending credit that is looked for again on a back-off for 24 hours, then left `unconfirmed` (nothing credited) for operations. A transfer webhook is settled from SafeHaven's status query (`POST /transfers/tqs`) using the session id SafeHaven returned when the transfer was sent: NIP `00` completes it, an explicit Failed/Reversed refunds it, anything else leaves it open. Consumer wallets are handled outside this module: their balance is always SafeHaven's own (see 1.4).

The merchant mobile app is the only client. Staff sign in with `UserRole.MERCHANT`
tokens; the refresh cookie is scoped to `/api/v1/merchant/auth`. Money fields are
integer kobo.


### 2.44 Notifications: Web Push (browsers)

Web Push (VAPID) for bridgepay-client and bridgepay-assistant: alerts reach a browser with no BridgePay tab open. Users and payment assistants use the same endpoints (the server tells them apart by the token's roles).

- **Public key** `GET /notifications/web-push/public-key` → `{ "enabled": true, "public_key": "BN..." }`. `enabled: false` (and `public_key: null`) when the server has no VAPID keys; the app then does not offer it.
- **Subscribe** `POST /notifications/web-push/subscribe`, body: the browser's `PushSubscription.toJSON()`, `{ "endpoint": "https://fcm.googleapis.com/fcm/send/...", "keys": { "p256dh": "...", "auth": "..." } }` → `{ "subscribed": true }`. One per browser; subscribing again moves it to the signed-in account. Only the browsers' push services are accepted as `endpoint` (Google FCM, Mozilla, Apple, Windows); anything else is `400`.
- **Unsubscribe** `POST /notifications/web-push/unsubscribe`, body `{ "endpoint": "..." }` → `{ "subscribed": false }`. Call on sign-out.

When a notification is delivered and the person has **no socket connected**, it is also sent by Web Push to each of their browsers, under the same preference as the socket alert. With a tab open, the socket alert covers it. The push payload is `{ "title", "body", "url", "tag" }`; `url` is the page to open (users: `/payment-requests?sheet=<id>`, `/transactions/<id>` or `/`; assistants: `/my-work` or `/dashboard`). Subscriptions the push service reports gone are deleted. Server config: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (generate with `npx web-push generate-vapid-keys`).

### Merchant Register: Send Email Code

Start (or restart) organisation registration; emails a 6-digit code.

- **URL**: `/merchant/register/email-code`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "treasurer@gracechapel.org" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Code sent to your email address.", "data": null }
  ```

### Merchant Register: Verify Email

- **URL**: `/merchant/register/verify-email`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "treasurer@gracechapel.org", "otp": "123456" }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Email confirmed", "data": { "sessionToken": "ey..." } }
  ```
  Send `sessionToken` as `Authorization: Bearer` for the remaining steps.

### Merchant Register: Submit Director Identity

SafeHaven identity initiation for one director/trustee of the organisation. No date of
birth is taken — the OTP to the BVN/NIN phone is the proof, and the corporate
sub-account only needs a validated identity.

- **URL**: `/merchant/register/identity`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  { "identity_type": "BVN", "identity_number": "12345678901" }
  ```
- **Success Response**: `{ "status": "success", "message": "OTP sent to the phone linked to this identity", "data": { "providerMessage": "..." } }`

### Merchant Register: Verify Director OTP

- **URL**: `/merchant/register/identity/verify`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  { "otp": "123456" }
  ```
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Identity confirmed",
    "data": {
      "firstName": "Adewole", "middleName": "", "lastName": "Azeez",
      "dateOfBirth": "15/06/1990", "gender": "male", "phone": "08106454127",
      "address": { "state": "Lagos", "lga": "Ikeja", "city": "Ikeja", "street": "9 Allen Avenue" }
    }
  }
  ```
  `GET /merchant/register/identity/preview` returns the same record again.

### Merchant Register: Complete

Creates the organisation (`PENDING_APPROVAL`), its owner (the verified director), the
default **General** purpose and the SafeHaven corporate sub-account
(`companyRegistrationNumber` = the CAC number, `identityId` = the director's), then
signs the owner in and sets the `refresh_token` cookie.

- **URL**: `/merchant/register`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  {
    "password": "Secret123",
    "phone": "08106454127",
    "organisation": {
      "name": "Grace Chapel Lagos",
      "type": "non_profit",
      "type_detail": "Church",
      "registration_number": "RC123456",
      "address": { "state": "Lagos", "lga": "Ikeja", "city": "Ikeja", "street": "9 Allen Avenue" }
    }
  }
  ```
  `type`: `business | non_profit` (see `GET /organisation-types`). `type_detail`: what the organisation is in its own words, 2–60 characters, required. `registration_number`: `RC`/`BN` + 5–8 digits.
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Account created",
    "data": {
      "accessToken": "ey...",
      "user": { "id": "...", "email": "...", "firstname": "Adewole", "lastname": "Azeez", "role": "owner" },
      "merchant": { "id": "...", "name": "Grace Chapel Lagos", "status": "PENDING_APPROVAL", "account_number": "0123456789" }
    }
  }
  ```
  `account_number` is `null` if SafeHaven provisioning failed; the organisation is still created and ops can retry.

### Merchant Auth: Login

- **Lockout**: 5 wrong passwords lock the staff account for 15 minutes (`401` / `1006`, message says how long); a successful sign-in clears the counter. The staff member gets a security notification when it happens.
- **URL**: `/merchant/auth/login`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  { "email": "treasurer@gracechapel.org", "password": "Secret123" }
  ```
- **Success Response**: `{ "status": "success", "message": "Signed in", "data": { "accessToken": "ey...", "user": { ... }, "merchant": { "id", "name", "status", "type" } } }` — also sets the `refresh_token` cookie. `merchant.type` is `business` or `non_profit`; the merchant app words money received as "collections" and "payments" for a business and "donations" for a non-profit. The same split applies to the "received" notification ("Payment received" / "Gift received") and the export's payer columns ("Paid by" / "Donor"). The records and the fee are identical for both.

### Merchant Auth: Forgot Password

Emails a single-use reset link (`MERCHANT_APP_RESET_URL?token=…`, valid 30 minutes). Always 200.

- **URL**: `/merchant/auth/forgot-password`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**: `{ "email": "treasurer@gracechapel.org" }`

### Merchant Auth: Reset Password

Consumes the link token, sets the password and signs every device out. The same link (with `&invite=1`) is what an invited staff member receives: their first password here accepts the invitation (`status` becomes `active`) and the organisation gets a "New team member" notification.

- **URL**: `/merchant/auth/reset-password`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**: `{ "token": "<64 hex chars>", "password": "Secret123" }`

### Merchant Auth: Refresh Token

- **URL**: `/merchant/auth/token/refresh`
- **Method**: `POST`
- **Auth Required**: `refresh_token` cookie
- **Success Response**: `{ "data": { "accessToken": "ey..." } }` — rotates the cookie.

### Merchant Auth: Logout

- **URL**: `/merchant/auth/logout`
- **Method**: `POST`
- **Auth Required**: `refresh_token` cookie (optional)

### Merchant Auth: Fingerprint / Face ID Sign-in

A credential bound to one phone. The server stores only the SHA-256 of its secret; the phone keeps the secret in the Keychain/Keystore and reads it only after the OS biometric prompt. At most 5 phones per person (the oldest is dropped).

- **Turn on** `POST /merchant/auth/biometric/enable` (merchant access token), body `{ "device_name"?: "Pixel 8" }` → `{ "data": { "credential_id", "secret" } }`. The secret is shown once.
- **Sign in** `POST /merchant/auth/biometric/login` (no auth), body `{ "credential_id", "secret": "<64 hex>" }` → the same session as `/merchant/auth/login` (sets the `refresh_token` cookie) plus `biometric: { "credential_id", "secret" }`. The secret sent is replaced: store the new one. A wrong secret switches the credential off; so do a password reset, removal from the team and turning it off. Refusals are `401` ("Sign in with your password").
- **Turn off** `POST /merchant/auth/biometric/disable` (no auth), body `{ "credential_id", "secret" }` — used by "Switch account". Needs the phone's current secret; a wrong one changes nothing.

### Merchant: Delete Account

Settings → Delete account (App Store 5.1.1(v), Google Play).

- **Staff member** (any role but owner): `POST /merchant/account/delete` `{ "password", "reason"? }` → `{ "outcome": "deleted", "deletion_scheduled_for" }`. Their login is switched off at once (signed out everywhere, fingerprint sign-in and pushes off) and the owner is told. Operations can restore it until `deletion_scheduled_for` (`ACCOUNT_DELETION_GRACE_DAYS`, 30 by default); then the email is released for a new sign-up (the original kept in `archived_email`). Name, phone, BVN/NIN and date of birth are **kept for the AML record-keeping period** (`MERCHANT_RECORD_RETENTION_DAYS`, never under 1,826 days / 5 years) for the CBN, NFIU and law enforcement, then anonymised. Payments, transfers and the ledger are never deleted.
- **Super Admin** (role `owner`): the same call asks BridgePay to close the organisation → `{ "outcome": "closure_requested", "closure_requested_at" }`. Refused (409) while any pocket holds money, a transfer is in progress or a received payment is still being confirmed. The organisation works as normal until operations confirm (`POST /admin/merchants/:id/closure/confirm`: DEACTIVATED, every login closed as above) or decline (`POST /admin/merchants/:id/closure/decline` `{ "reason" }`, shown to the organisation). `DELETE /merchant/account/closure` cancels the request. Requests appear in the operations alerts.
- **Before confirming**: `GET /merchant/account/deletion` → `{ "kind": "delete_login" | "close_organisation", "grace_days", "closure_requested_at", "blockers": [ "Move out the money first: …" ] }`.

### Merchant Transfers: Saved Recipients

Every transfer that leaves the organisation's account saves its recipient (one per bank + account number, shared by the organisation's staff). The account is still confirmed by name enquiry on every transfer.

- **List** `GET /merchant/transfers/beneficiaries` → `[ { "id", "bank_code", "bank_name", "account_number", "account_name", "logo_url", "last_sent_at", "transfer_count" } ]`, most recent first, 50 at most.
- **Remove** `DELETE /merchant/transfers/beneficiaries/:id` (owner, admin or treasurer) → `{ "removed": true }`. Sending to the account again saves it again.

### Merchant: One Withdrawal or Transfer

- **URL**: `GET /merchant/withdrawals/:id` → the same item as `recent` in the withdrawals overview (for a receipt opened from Home or a notification). 404 for another organisation's.

### Merchant: Registration Documents (KYB)

What the organisation must provide depends on its type. Business: `cac_certificate`, `cac_status_report`, `proof_of_address`. Non-profit: `cac_it_certificate`, `constitution`, `proof_of_address`. Files are private (S3 `AWS_S3_BUCKET_NAME`, encrypted; never a public link); only operations can open them.

- **List** `GET /merchant/documents` (any staff) → `{ "status": "incomplete" | "in_review" | "needs_attention" | "approved", "can_upload", "documents": [ { "kind", "title", "description", "document": null | { "id", "kind", "status": "in_review" | "approved" | "rejected", "file_name", "mime_type", "size_bytes", "uploaded_at", "reviewed_at", "rejection_reason" } } ] }`
- **Upload or replace** `POST /merchant/documents/:kind` (owner or admin), `multipart/form-data` with `file`: a PDF, JPG, PNG or WebP (judged by its bytes) up to 10 MB → the document, `in_review`. The earlier copy of that kind becomes `replaced` (kept).

### Merchant: Dashboard

- **URL**: `/merchant/dashboard`
- **Method**: `GET`
- **Auth Required**: Yes (merchant access token)
- **Success Response**:
  ```json
  {
    "data": {
      "organisation": { "name": "Grace Chapel Lagos", "logo_url": null, "type": "non_profit" },
      "staff_first_name": "Adewole",
      "total_balance_kobo": 0,
      "currency_code": "NGN",
      "collection_account": {
        "bank_name": "Safe Haven MFB",
        "account_number": "0123456789",
        "account_name": "Grace Chapel Lagos"
      },
      "giving_this_month": { "raised_kobo": 0, "donation_count": 0 },
      "unread_notifications": 0,
      "recent_activity": [],
      "approval_status": "PENDING_APPROVAL"
    }
  }
  ```
- **Notes**: `collection_account` is the organisation's SafeHaven sub-account, the one donors pay into by bank transfer. It is returned in full because staff share it. It is `null` until the sub-account has been provisioned. The settlement account, where withdrawals go, stays masked and is on `/merchant/settings`.

### Merchant: Settings

- **URL**: `/merchant/settings`
- **Method**: `GET`
- **Auth Required**: Yes
- **Success Response**:
  ```json
  {
    "data": {
      "organisation": { "name": "...", "logo_url": null, "registration_number": "RC123456", "type": "non_profit" },
      "me": { "id": "...", "name": "Adewole Azeez", "email": "...", "role": "owner", "status": "active", "is_me": true },
      "settlement_account": { "bank_name": "", "account_name": "", "account_last4": "", "verified": false },
      "staff": [ { ... } ],
      "has_passcode": false,
      "push_notifications": true,
      "approval_status": "PENDING_APPROVAL"
    }
  }
  ```

### Merchant: Business Profile

What the organisation does, where and at what size, so BridgePay can profile and group organisations (compliance, opportunities, deals, investment). Filled in from Settings → Business profile after sign-up; nothing in it is required to use the app. Everyone on the team can read it; the Super Admin (`owner`) and admins change it (others get `403` / `1004`).

- **Get** — `GET /merchant/profile`
  `{ "organisation": { "name", "type", "type_detail", "registration_number" }, "profile": { "description", "sector", "sector_label", "sub_sector", "sub_sector_label", "founded_year", "staff_band", "staff_band_label", "monthly_volume_band", "monthly_volume_band_label", "volume_label", "website", "instagram", "facebook", "x", "whatsapp", "head_office": { "street", "city", "lga", "state", "country", "…_code" }, "branches": [ { "id", "name", "address": { … } } ], "updated_at", "completed_at", "completion": { "complete", "done", "total", "missing": [ { "field", "label" } ] } }, "can_edit", "options": { "sectors": [ { "code", "label", "sub_sectors": [ { "code", "label" } ] } ], "staff_bands": [ { "code", "label" } ], "volume_bands": [ … ], "volume_label": "Monthly sales" | "Monthly donations", "max_branches": 50 } }`
  `sectors` are this organisation type's own list (`merchant-profile.catalogue.ts`). The profile is complete once description, sector, category, year started, staff band and monthly volume are filled in; online links and branches are optional.
- **Update** — `PATCH /merchant/profile` (30 a minute). Any of `{ "description" (20–500), "sector", "sub_sector", "founded_year", "staff_band", "monthly_volume_band", "website", "instagram", "facebook", "x", "whatsapp" }`; `null` or `""` clears one. The category must sit under the sector (a category alone sets its sector; changing the sector drops a category from another one). Links are tidied: a website gains `https://`, social fields keep the handle from `@name` or a profile link on that site's own domain, WhatsApp becomes `+234…` from a local number. Returns the Get response. `400` / `2001` with the field on anything else.
- **Branches** — `POST /merchant/profile/branches`, `PATCH /merchant/profile/branches/:id`, `DELETE /merchant/profile/branches/:id`. Body `{ "name": "Lekki branch", "address": { "state", "lga", "city", "street", "country_code"?, "state_code"?, "lga_code"?, "city_code"? } }`, checked against the place lists like sign-up. Up to 50. Return the Get response.

### Merchant: Settlement Account

Where payouts (withdrawals) go. The Super Admin (`owner`) names the account in Settings → Settlement account; it is checked twice before any money goes there:

1. **Automatic, at once**: SafeHaven name enquiry gives the bank's name for the account, and it must be the organisation's **CAC name** (its BridgePay account name: SafeHaven opens the corporate account from the CAC record). Both names are reduced to their words; legal-form words (LTD, LIMITED, PLC, NIG, …) are set aside; the words must be the same (any order), or the bank's name may be the CAC name cut short (18+ letters). Anything else is **declined** there and then (`settlement-name-match.ts`).
2. **Manual**: BridgePay operations approve or reject every account that passed. Name enquiry runs again at approval.

The current settlement account keeps working until a new one is approved. Every request is kept (`merchant_settlement_requests`) for compliance. Approval and rejection notify the team (push).

- **Get** — `GET /merchant/settlement-account` (everyone on the team)
  `{ "cac_name", "current": { "bank_name", "account_name", "account_last4", "approved_at" } | null, "pending": <request> | null, "history": [<request>] (last 10), "can_request" }`
  `<request>`: `{ "id", "bank_name", "bank_code", "account_name", "account_last4", "status": "pending_review" | "declined" | "approved" | "rejected" | "cancelled", "name_check": { "matched", "reason" }, "review_note", "reviewed_at", "created_at" }`
- **Ask** — `POST /merchant/settlement-account` (Super Admin only; 10 an hour), body `{ "bank_code", "account_number" }` (`bank_code` from `GET /merchant/transfers/banks`). Returns the Get response plus `{ "decision": "pending_review" | "declined", "message" }`; a declined request is a `200` with `decision: "declined"`. A new request replaces one already waiting. `403` / `1004` for anyone else; `400` if it is already the settlement account or the organisation's own BridgePay account, or name enquiry finds nothing; `429` / `3005` after 5 declines in a day; `409` / `3003` while the organisation has no CAC name yet (no BridgePay account).
- **Withdraw the waiting request** — `DELETE /merchant/settlement-account/request` (Super Admin only). `404` if nothing waits.

**Operations** — `/admin/settlement-requests` (SUPER_ADMIN, ADMIN, COMPLIANCE_LEAD):
- `GET /admin/settlement-requests?status=pending_review&merchant_id=&page=&limit=` — paginated; waiting requests oldest first. Each `{ "id", "status", "bank_name", "bank_code", "account_number" (whole), "account_name", "auto_check": { "matched", "reason", "cac_name", "account_words", "cac_words", "checked_at" }, "requested_by", "replaces_last4", "reviewed_by", "reviewed_at", "review_note", "approval_account_name", "created_at", "organisation": { "id", "name", "registration_number", "status", "cac_name", "current_settlement": { "bank_name", "account_name", "account_last4" } | null } }`.
- `GET /admin/settlement-requests/:id` — one.
- `PATCH /admin/settlement-requests/:id/approve`, body `{ "note"? }` — it becomes the settlement account (`verified`, with `request_id`, `approved_by`, `approved_at`). `400` if the bank no longer names it after the company; `409` / `3003` if it was already decided.
- `PATCH /admin/settlement-requests/:id/reject`, body `{ "note" }` (5–500, shown to the organisation).

`PATCH /admin/merchants/:id/approve` with bank details (operations setting the account at approval) runs the same name check: `400` if the account isn't in the CAC name, or if the organisation has no CAC name yet (approve without an account instead). The account it sets is recorded as an `approved` request, and any request waiting is cancelled.

### Payment link money: 24-hour hold

Money paid through a payment link can leave the organisation **24 hours after it is booked** into its pocket (`booked_at`). Until then it counts in the pocket's balance but can't be withdrawn, transferred or moved to another pocket. Withdrawal and transfer quotes and confirmations, and pocket moves, answer `400` / `5002` with the amount held and when the next part is free. Nothing is moved; the hold lifts by itself. `GET /merchant/withdrawals/overview` gives each purpose `available_kobo` (free now), `balance_kobo`, `held_kobo` and `held_until` (when the next part is free).

### Merchant: Staff

The person who registered the organisation (role `owner`, shown to people as **Super Admin**) manages the team; everyone else gets `403` / `1004`. The stored value stays `owner`; only the label changed. The team is listed on `GET /merchant/settings` as `staff`, each `{ "id", "name", "email", "role", "status": "active" | "invited", "is_me" }`. Assignable roles are `admin`, `treasurer` and `approver`; nobody can change or remove themselves or the Super Admin (`403`).

- **Invite** — `POST /merchant/staff` (10 a minute), body `{ "first_name", "last_name", "email", "role" }`. Creates the staff member as `invited` and emails a link to set their password (valid 7 days; logged instead of emailed in development). `409` / `3002` if the email belongs to another organisation or is already on the team (or already invited). Someone removed earlier comes back as a fresh invitation. Returns the staff member.
- **Resend invitation** — `POST /merchant/staff/:id/resend-invite` (5 a minute). A new 7-day link; the old one stops working. `409` / `3003` once they have joined.
- **Change role** — `PATCH /merchant/staff/:id`, body `{ "role" }`. The member gets an "Your role changed" notification. Returns the staff member.
- **Remove** — `DELETE /merchant/staff/:id`. Deactivates the account, clears their passcode and signs them out of every device. Returns `{ "removed": true }`.
- Unknown or removed ids, or members of another organisation, are `404`.

### Merchant: Set / Change Passcode

4-digit transaction passcode that confirms withdrawals. `current_pin` is required when one is already set; 5 wrong attempts clear it.

- **URL**: `/merchant/passcode`
- **Method**: `PUT`
- **Auth Required**: Yes
- **Request Body**: `{ "current_pin": "1234", "new_pin": "4321" }`

### Merchant: Push Tokens

- **URL**: `/merchant/notifications/push-token` (`POST`) and `/merchant/notifications/push-token/remove` (`POST`, on sign-out), body `{ "token": "ExponentPushToken[...]" }`.
- **Notes**: Every merchant notification is also pushed (Expo) to the phones of the people it is for: organisation-wide notices to every active staff member while the organisation's `push_notifications` setting is on; a personal security notice (e.g. passcode reset, new sign-in) always. A phone belongs to one staff member at a time (registering moves the token); Expo's DeviceNotRegistered drops it. Pushes carry `data.screen = "notifications"`.

### Merchant: Reset a Forgotten Passcode

- **URL**: `/merchant/passcode/reset`
- **Method**: `POST` (5 a minute)
- **Auth Required**: Yes
- **Request Body**: `{ "password": "<account password>", "new_pin": "4321" }`
- **Notes**: The account password stands in for the forgotten passcode. A wrong password answers `400` / `1002` and counts towards the sign-in lockout (5 wrong → 15 minutes, `400` / `OTP_ATTEMPTS_EXCEEDED` while locked). On success the passcode is replaced, its wrong-attempt count cleared, and the staff member gets a "Passcode reset" security notification.

### Merchant: Push Notifications

- **URL**: `/merchant/settings/notifications`
- **Method**: `PATCH`
- **Auth Required**: Yes
- **Request Body**: `{ "enabled": true }`

### Merchant Purposes: List

- **URL**: `/merchant/purposes`
- **Method**: `GET`
- **Auth Required**: Yes (merchant access token)
- **Success Response**:
  ```json
  { "data": [ { "id": "...", "name": "General", "icon": "chart", "color": "purple", "is_default": true, "balance_kobo": 637250 } ] }
  ```

### Merchant Purposes: Create / Rename / Delete

- **URL**: `/merchant/purposes` (`POST`), `/merchant/purposes/:id` (`PATCH` rename, `DELETE`)
- **Auth Required**: Yes
- **POST Body**: `{ "name": "Building Fund", "icon": "building", "color": "purple" }` — icons `chart|building|heart|gift|academic|home|sparkles|globe|users|book`, colours `purple|violet|green|forest|orange|gold|red|wine`.
- **PATCH Body**: `{ "name": "Building Fund" }`
- **DELETE**: refused for General (DON-13), for a purpose that still holds a balance, and while a move is in flight to or from it. The delete is one guarded write, so money that lands during the request is never left in a deleted purpose. Soft-deletes.
- A purpose is called a **pocket** for a `business` organisation. It is the same record and the same routes; only error messages and the merchant app's wording differ.

### Merchant Purposes: Share Link

A public page where anyone can pay into a purpose without the app.

- **URL**: `/merchant/purposes/:id/share-link` (`POST`) — any staff member. Makes the link on first use and returns the same one from then on: `{ "url": "https://www.bridgepay.com.ng/pay/<token>", "code": "BP-7K2QXM", "name", "organisation_name", "account": { "number", "name", "bank" } }`. `409` until the organisation is active with an account number. The page's address comes from `PAY_LINK_BASE_URL`.
- **URL**: `/pay-links/:token` (`GET`) — **no auth**, 30 requests a minute. What the page shows: `{ "organisation": { "name", "logo_url" }, "kind": "pocket" | "purpose", "name", "is_default", "account": { "number", "name", "bank" }, "code", "instant_account", "instant_fee": { "bps": 170, "min_kobo": 1000, "max_kobo": 20000 } }`. `instant_fee` is the fee the payer pays on top when paying to a per-payment account number (`bps` is hundredths of a percent), so the page can show it before asking for one. No balances. `404` ("This payment link is not available") for an unknown token, a deleted purpose, or an organisation that is not active.
- **URL**: `/merchant/purposes/:id/progress` (`PUT`): OWNER / ADMIN. Body `{ "enabled": true, "target_kobo": 500000000 | null, "ends_at": "2027-01-31T22:59:59.000Z" | null }` → `{ "enabled", "target_kobo", "ends_at" }`. Whether anyone holding the link may see what the pocket has raised (the box for the organisation's website), with an optional target (whole naira, up to ₦100 billion) and end date (must not have passed). All three are replaced together: leaving the target or the end date out clears it. Off by default: a link alone never shows money. `POST …/share-link` now also returns `"embed_url"` (the page address plus `/embed`, to put in an `<iframe>`) and `"progress": { "enabled", "target_kobo", "ends_at" }`.
- **URL**: `/pay-links/:token/progress` (`GET`): **no auth**, 60 a minute. → `{ "organisation": { "name", "logo_url" }, "kind", "name", "is_default", "contributors", "raised_kobo", "target_kobo", "percent", "ends_at", "pay_url" }`. `404` (the same as an unknown link) unless the organisation turned progress on. `contributors` is the number of payments into the pocket, ever, so someone who paid twice counts twice; `raised_kobo` is what those payments came to (what payers sent, before any fee; BridgePay commissions are not counted). `percent` is whole, rounded down, over 100 when the target was passed, and null without a target. Only totals: no names, no balance, nothing about money taken out.
- Every purpose shares the organisation's one account number, so `code` is what routes a transfer: a credit whose narration carries it (any case, with a hyphen, a space or neither) is booked to that purpose; the older `BPP:<purposeId>` tag still works; anything else goes to General.

#### Paying a link without a narration

When `instant_account` is true (`PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED="true"` and `SAFEHAVEN_COLLECTION_ACCOUNT` set), the page can ask for an account number made for one payment (a SafeHaven virtual account, 30 minutes, exact amount only). Whatever is paid there belongs to the link's purpose. **Fee (pricing sheet, "Create payment link for collection, Dynamic Bank Transfer", the customer bears it):** the payer transfers the amount plus 1.7% of it, rounded up to a whole naira, at least ₦10 and at most ₦200. The organisation receives the amount in full.

- **URL**: `/pay-links/:token/payments` (`POST`) — **no auth**, 6 a minute. Body `{ "amount_kobo": 500000 }` (whole naira, ₦1 to ₦5,000,000). → `{ "reference": "BPL-…", "status": "awaiting", "amount_kobo", "fee_kobo", "total_kobo", "account": { "number", "name": "BridgePay Checkout", "bank": "Safe Haven MFB" }, "expires_at", "received_at": null }`. `amount_kobo` is what the organisation receives; the payer must transfer exactly `total_kobo` (`amount_kobo` + `fee_kobo`), which is what the account accepts. `409` when switched off, `429` when the organisation has 200 unpaid ones open, `503` when SafeHaven gives no account (the page falls back to the plain details).
- **URL**: `/pay-links/:token/payments/:reference` (`GET`) — **no auth**, 40 a minute. Same shape; `status` is `awaiting` | `received` | `expired` | `failed`. Asks SafeHaven (at most every 15 seconds per payment) while awaiting, so the page needs no webhook to see the money.
- **How the money moves**: SafeHaven settles a virtual account only into one of BridgePay's own accounts (an organisation's sub-account is refused; verified in production 3 Dec 2026). The payment lands in `SAFEHAVEN_COLLECTION_ACCOUNT` and is sent on to the organisation at once (`BPL-FWD-…`, an internal transfer). The organisation is sent, and credited, the amount in full (`amount_kobo`, no fee on its record). SafeHaven takes its charge out of what arrived; what is left of the payer's fee is BridgePay's (`bridgepay_kobo` on the payment). Once the organisation has been paid (`completed`), that part is moved from the collection account to `SAFEHAVEN_REVENUE_ACCOUNT` (`BPL-REV-…`, narration `BridgePay fee for BPL-…`): recorded on the payment before it is requested, a refusal retried later under a new reference (up to 6 times, then `needs_review`), no answer asked about by status query and never re-sent (`needs_review` after 24 hours). The every-minute run retries and catches up forwarded payments not yet moved, but only those forwarded on or after the `pay_link_revenue_from` setting (`{ "from": ISO date }`, recorded at the first start-up with this code). Older payments are never moved automatically, in case their part was moved by hand; to catch them up on purpose, set an earlier `from` in that setting (read on every run). Nothing moves while `SAFEHAVEN_REVENUE_ACCOUNT` is unset (logged). Should SafeHaven's charge ever exceed the fee, the organisation gets all that is left and BridgePay nothing. A payment started before the fee (`payer_fee_kobo` 0) settles the old way: what arrived less SafeHaven's charge, booked with the charge as `bank_fee_kobo`.
- **Safeguards**: recorded (`pay_link_payments`) before SafeHaven is asked for anything; what arrived is read from SafeHaven (`GET /virtual-accounts/:id/transaction`), never from the unsigned `virtualAccount.transfer` webhook, and must carry our reference; the account is deleted after its one payment; the forward is recorded before it is requested, retried under a new reference when refused (2 minutes, doubling to an hour, 6 times), and only asked about (`/transfers/tqs`), never re-sent, when it got no answer; the booking into the purpose goes through the usual statement check, keyed on the statement line, so it happens once. Anything unresolved after 6 refusals or 24 hours becomes `needs_review` with the money still in the collection account.
- **Admin**: `GET /admin/pay-links/payments?status=&page=&limit=` (ADMIN / SUPER_ADMIN; CUSTOMER_SERVICE read-only — retry and settle stay admin-only) → `{ "collected_kobo", "collected_count", "earned_kobo", "earned_count", "held_kobo", "held_count", "needs_review_count", "total", "page", "pages", "payments": [ { "id", "reference", "merchant_id", "merchant_name", "status", "amount_kobo", "received_kobo", "charge_kobo", "forward_kobo", "payer_fee_kobo", "bridgepay_kobo", "revenue_status", "revenue_reference", "revenue_failure_reason", "revenue_swept_at", "payer_name", "account_number", "session_id", "forward_reference", "forward_attempts", "failure_reason", "resend_safe", "settled_by_hand", "review_actions": [ { "at", "by", "action", "note" } ], "created_at", "received_at", "forwarded_at" } ] }`. `collected_*` is what completed link payments have put in organisations' accounts, ever (the amounts, without fees). `earned_*` is BridgePay's fees from link payments, ever; each payment's `revenue_status` (`null` not started, `sending`, `completed`, `failed` = refused and retrying, `needs_review`) says whether its part has reached the revenue account. `held_*` is organisations' money still in the collection account (`received`, `forwarding`, `needs_review`). Statuses: `creating`, `awaiting_payment`, `received`, `forwarding`, `completed`, `expired`, `failed`, `needs_review`.
- **Admin, resolving `needs_review`** (ADMIN / SUPER_ADMIN; 409 when the payment is not in review; every action is appended to `review_actions` with the admin's id):
  - `POST /admin/pay-links/payments/:id/retry` `{ "confirm_not_sent"?: boolean, "note"?: string }`. SafeHaven is asked about the last forward first. It went through → finished and booked, nothing sent: `{ "outcome": "already_sent", "status": "completed" }`. It is known not to have left (`resend_safe`, or SafeHaven reports it failed) → sent again under a new reference, with the retry count reset: `{ "outcome": "sent_again", "status", "failure_reason" }` (`status` is `received` when that attempt was refused too; it then retries by itself). No final answer → **409** unless `confirm_not_sent` is true: the admin must first look for the forward reference on the collection account's statement, since sending on a guess could pay twice.
  - `POST /admin/pay-links/payments/:id/settle` `{ "note": string (10–500) }`. For a payment someone paid to the organisation from the SafeHaven dashboard: closes it (`completed`, `settled_by_hand: true`) and moves nothing. The transfer made by hand reaches the organisation as an ordinary credit, booked to its General purpose like any other. `note` says how it was paid (session id or reference).

### Merchant Purposes: Move Money (pockets)

Moves money from one of a business's pockets to another. Nothing leaves the organisation, so there is no fee and no passcode.

- **URL**: `/merchant/purposes/move`
- **Method**: `POST` (20 a minute)
- **Headers**: `X-Idempotency-Key` (required, 8–128 chars). The same key returns the same move, and finishes it first if an earlier attempt was interrupted.
- **Request Body**: `{ "from_purpose_id": "...", "to_purpose_id": "...", "amount_kobo": 500000 }`
- **Success Response**: `{ "data": { "id", "reference": "BPM-…", "status": "completed", "amount_kobo", "from": { "id", "name", "balance_kobo" }, "to": { "id", "name", "balance_kobo" }, "created_at" } }`
- **Who**: `business` organisations that are `ACTIVE` or `PENDING_APPROVAL`, staff who are `owner`, `admin` or `treasurer`. Anyone else gets `403` / `1004`. A non-profit's purposes hold money donors gave for a stated purpose, so they are not moved here.
- **Errors**: `400` / `5002` when the source does not hold the amount; `400` / `2001` for the same pocket on both sides; `404` when either pocket is not an active pocket of this organisation.
- **How it stays correct**: the move is recorded (`merchant_purpose_moves`), then the destination is held, the source debited and the destination credited. Each step is a single atomic update that leaves a marker in the purpose's `pending_moves` and does nothing if its marker is already there, so the request, a retry and the once-a-minute recovery job can all run it and the balances change exactly once. Ledger reconciliation counts settled moves, and the applied legs of one caught mid-flight.

### Merchant Purposes: Insight

A month of giving, in total and per purpose.

- **URL**: `/merchant/purposes/insight?month=YYYY-MM` (defaults to the current month, Africa/Lagos)
- **Method**: `GET`
- **Success Response**:
  ```json
  { "data": { "month": "2026-09", "raised_kobo": 350000, "donation_count": 3, "can_move": false, "purposes": [ { ...purpose, "raised_kobo": 350000, "donation_count": 3 } ] } }
  ```
  `GET /merchant/dashboard` → `giving_this_month: { raised_kobo, donation_count }` is the same total for the current month. `can_move` is true for a `business`, whose app then offers "Move money" between pockets.

### Merchant Purposes: Detail

- **URL**: `/merchant/purposes/:id?month=YYYY-MM`
- **Method**: `GET`
- **Success Response**: `{ "data": { "month", "purpose": { ...insight item }, "activity": [ { "id", "type": "donation" | "withdrawal" | "move_in" | "move_out", "counterparty_name", "purpose_name", "amount_kobo", "created_at", "bank": { "name", "code", "logo_url" } | null } ] } }`. For a move, `counterparty_name` is the pocket on the other side. `bank` is set on withdrawals and transfers (the bank paid, `logo_url` a path on this server or null) and is `null` otherwise; the dashboard's `recent_activity` items carry it too. Moves appear here only, not in the dashboard's `recent_activity`.

### Merchant Donations: List

Cursor-paged, newest first; `total_kobo`/`count` cover the whole filter.

- **URL**: `/merchant/donations?month=YYYY-MM&purpose_id=&cursor=`
- **Method**: `GET`
- **Period**: `month=YYYY-MM` for a month, or `from=YYYY-MM-DD&to=YYYY-MM-DD` for chosen dates (Lagos calendar days, both included; they override `month`), or neither for all time. The response's `month` is then `"2026-09"`, `"2026-09-01..2026-09-30"` or `"all"`.
- **Success Response**:
  ```json
  { "data": { "month": "2026-09", "total_kobo": 350000, "count": 3, "donations": [ { "id", "donor_name": "Ada O.", "purpose": { "id", "name", "icon", "color" }, "amount_kobo", "created_at" } ], "next_cursor": null } }
  ```
  `donor_name` is `null` for anonymous gifts (NFR-24).

### Merchant Donations: Detail

- **URL**: `/merchant/donations/:id`
- **Method**: `GET`
- **Success Response**: list item plus `reference` (`BPD-…`), `fee_kobo`, `net_kobo`, `status: "completed"`, `purpose_account_last4`.

### Merchant Donations: Export

- **URL**: `/merchant/donations/export?month=YYYY-MM&purpose_id=`
- **Method**: `GET`
- **Period**: as for the list (`month`, `from`/`to`, or neither for all time).
- **Success Response**: `data` is CSV text (Date, Reference, Purpose, Donor, Donor email, Amount, Fee, Net). Donor emails only where consent was given (MER-31).

How gifts get in: a completed SafeHaven credit to an organisation's account is recorded by the webhook (`handleCreditWebhook`) into General, or into the purpose named by a `BPP:<purposeId>` tag in the transfer narration. Fee (pricing sheet, INFLOW): BridgePay takes nothing from money received. A bank transfer loses only the bank partner's own charge, as SafeHaven reports it (`fees` on the statement line, else on the webhook), never more than the payment; a gift from the BridgePay app arrives whole (its 1% fee was the donor's). Each record keeps `fee_breakdown` with `charged_by_bank: true` and `bridgepay_fee_kobo: 0`, so the fee sweep takes none of it; the purpose is credited the net amount. Gifts booked before this pricing keep their old fee, which was BridgePay's.

### Merchant Transactions: List

The business app's Transactions tab: a period's payments received and transfers sent, merged newest first, cursor-paged (20 a page). Moves between the organisation's own pockets are left out, as in the dashboard feed.

- **URL**: `/merchant/transactions?month=YYYY-MM&direction=all|in|out&cursor=`
- **Method**: `GET`
- **Query**: `direction` defaults to `all`; `in` lists payments only, `out` transfers only.
- **Period**: `month=YYYY-MM` for a month, or `from=YYYY-MM-DD&to=YYYY-MM-DD` for chosen dates (Lagos calendar days, both included; they override `month`), or neither for all time. The response's `month` is then `"2026-09"`, `"2026-09-01..2026-09-30"` or `"all"`.
- **Success Response**:
  ```json
  { "data": { "month": "2026-09", "money_in_kobo": 350000, "money_out_kobo": 40000, "transactions": [ { "id", "type": "donation" | "withdrawal", "counterparty_name", "purpose_name", "amount_kobo", "created_at", "bank": { "name", "code", "logo_url", "is_bridgepay"? } | null, "status"? } ], "next_cursor": null } }
  ```
  Items are the same shape as the dashboard's `recent_activity`. `status` is set on transfers only, lowercased as in the withdrawals list (`processing`, `completed`, `failed`, …). `money_in_kobo` and `money_out_kobo` cover the whole period whatever `direction` is; money out leaves out `FAILED` and `REVERSED` transfers.

### Merchant Withdrawals: Overview

- **URL**: `/merchant/withdrawals/overview`
- **Method**: `GET`
- **Success Response**:
  ```json
  { "data": { "settlement_account": { "bank_name", "account_name", "account_last4", "verified" }, "can_withdraw": false, "blocked_reason": "Withdrawals unlock once BridgePay has approved your organisation.", "transfers": { "can_transfer": true, "blocked_reason": null, "limits": { "single_limit_kobo": 50000000, "daily_limit_kobo": 50000000, "used_today_kobo": 0, "daily_remaining_kobo": 50000000 } }, "purposes": [ { "id", "name", "icon", "color", "available_kobo", "balance_kobo", "held_kobo", "held_until" } ], "recent": [ { "id", "kind": "settlement" | "transfer", "beneficiary": { "bank_name", "account_name", "account_last4" }, "purpose", "amount_kobo", "fee_kobo", "fee_breakdown", "safehaven_charges": { "fee_kobo", "vat_kobo", "stamp_duty_kobo" } | null, "status", "reference", "created_at" } ] } }
  ```
  `transfers` says whether the organisation can send to other accounts right now, and the day's limits. `recent` mixes settlement withdrawals and transfers, newest first.
  `safehaven_charges` (receipts): what SafeHaven actually charged on the transfer, in kobo: its fee, VAT on it and stamp duty, read from SafeHaven's answer to the transfer request or to a status query. SafeHaven takes these from the organisation's account itself. `null` until an answer carried them (and on older transfers). The same field is on every withdrawal/transfer item: create responses, `GET /merchant/withdrawals/:id`.

### Merchant Withdrawals: Quote

Prices a payout like any transfer the organisation sends (interbank by its account tier, or BridgePay to BridgePay when the settlement account is with BridgePay; see Merchant Transfers) and re-confirms the settlement account by SafeHaven name enquiry (MER-18/19). Needs the organisation `ACTIVE` with a verified settlement account. Minimum ₦50.

- **Roles**: quote and create require the staff member to be an `owner`, `admin` or `treasurer`; an `approver` gets `403` / `1004`. Purpose create/rename/delete require `owner` or `admin`.
- **URL**: `/merchant/withdrawals/quote`
- **Method**: `POST`
- **Request Body**: `{ "purpose_id": "...", "amount_kobo": 5000000 }`
- **Success Response**: `{ "data": { "quote_id", "purpose", "amount_kobo", "fee_kobo", "total_debit_kobo", "stamp_duty_kobo", "beneficiary": { "bank_name", "account_name", "account_last4", "verified": true }, "expires_at" } }` (valid 10 minutes)
- `stamp_duty_kobo`: an estimate, for display, of the stamp duty SafeHaven takes on top (the pricing schedule's `stamp_duty`: ₦50 from ₦10,000 by default; 0 BridgePay to BridgePay). Not part of `fee_kobo` or `total_debit_kobo`; what SafeHaven actually took is `safehaven_charges.stamp_duty_kobo` on the withdrawal.

### Merchant Withdrawals: Create

Confirms a quote with the staff member's passcode (5 wrong attempts clear it), debits the purpose atomically and sends the SafeHaven transfer with `paymentReference = BPW-…`. A `Completed` response finalises it; `Pending` is finished by the outward-transfer webhook; failures refund the purpose. A failure means the bank answered and refused, or the request never left. If the transfer request got **no definite answer** (a timeout, a dropped connection, a 5xx, or "Duplicate transaction" on the client's automatic retry) the bank may have paid it, so nothing is refunded: the payout becomes `needs_review` with the money held, the caller gets `502`, and a late webhook or operations settles it. The same rule applies to a donor's gift (`POST /giving`), which stays `processing` for the recovery job.

- **URL**: `/merchant/withdrawals`
- **Method**: `POST`
- **Headers**: `X-Idempotency-Key` (required, 8–128 chars) — the same key returns the original withdrawal (BKD-03).
- **Request Body**: `{ "quote_id": "...", "pin": "1234" }`
- **Success Response**: `{ "data": { "id", "kind": "settlement", "beneficiary", "purpose", "amount_kobo", "fee_kobo", "fee_breakdown", "safehaven_charges", "status": "processing" | "completed", "reference": "BPW-…", "created_at" } }`
- A quote made by `/merchant/transfers/quote` is refused here with `404`.

### Merchant Transfers

Every organisation type (business and non-profit) can send money from a purpose to any other bank account or BridgePay account. A transfer is stored as a withdrawal with `kind: "transfer"`, so it shares the withdrawal's idempotency, record-first debit, refund-on-confirmed-failure, status recovery and operations review. Sending needs an `owner` (shown as Super Admin), `admin` or `treasurer`; an `approver` may also use Banks, Resolve and Quote, to ask for a transfer (see Transfer requests below). Every endpoint needs an `ACTIVE` organisation and a provisioned collection account; otherwise `403` / `1004` (a settlement withdrawal that is blocked keeps answering `401` / `1004`).

**Limits**: follow the organisation's KYC level at SafeHaven (from name enquiry on its own account, re-read daily; stored as `safehaven_kyc_level`): level 1, 2 or 3 uses the Business Level 1, 2 or 3 tier's `single_limit` and `daily_limit` (kobo, editable in the tiers collection; `0` means no cap). An unknown level uses Level 1. The limits object also returns `kyc_level` and `tier_name`. The day is the Africa/Lagos calendar day and counts every transfer that was not failed or reversed. Over the limit returns `400` / `6003`. Settlement withdrawals are not counted.

- **Banks** — `GET /merchant/transfers/banks`
  `{ "data": [ { "code": "999240", "name": "BridgePay (Safe Haven MFB)", "is_bridgepay": true, "logo_url": null }, { "code": "000013", "name": "GTBank", "is_bridgepay": false, "logo_url": "/public/bank-logos/guaranty-trust-bank.png" } ] }`
  BridgePay first, then the banks by name. Pick the BridgePay entry to pay a BridgePay user or organisation by account number. `logo_url` is a path on this server, e.g. `/public/bank-logos/zenith-bank.png` (prefix it with the server origin, not `/api/v1`), or `null` when no logo is known and always for BridgePay, which the app draws itself. BridgePay hosts the logos: `scripts/fetch-bank-logos.js` copies them from nigerianbanks.xyz into `public/bank-logos/` (shrunk to 128px) and writes `src/app/merchants/bank-logos.manifest.ts`; nothing is fetched at run time.
- **Resolve** — `POST /merchant/transfers/resolve` (30 a minute)
  Body `{ "bank_code": "000013", "account_number": "0123456789" }`. Runs a name enquiry and returns `{ "bank_code", "bank_name", "account_number", "account_name" }`. `400` / `2001` when the bank is not in the list, the account cannot be confirmed, or it is the organisation's own collection account.
- **Quote** — `POST /merchant/transfers/quote` (20 a minute)
  Body `{ "purpose_id": "...", "amount_kobo": 5000000, "bank_code": "000013", "account_number": "0123456789", "narration": "Invoice 204" }`. `narration` is optional, 60 characters at most. The name enquiry runs again here; an account name sent by the client is ignored. Minimum ₦50. Priced by the pricing sheet (`transfer-pricing.ts`), the same table as personal transfers: BridgePay to BridgePay is free up to ₦1,000, then ₦5; interbank is the bank partner's fee + 7.5% VAT (₦10 + ₦0.75 up to ₦1M, ₦25 + ₦1.88 to ₦2.5M, ₦50 + ₦3.75 above) plus BridgePay's fee by the organisation's **account tier** (its KYC level at SafeHaven): Tier 1 ₦5 to ₦50,000, ₦10 to ₦200,000; Tier 2 ₦5 to ₦10,000, ₦10 to ₦50,000, ₦15 to ₦1M; Tier 3 as Tier 2 then ₦25 to ₦2.5M and ₦30 above. A tier above its own rows uses Tier 3's. Response as the withdrawal quote (including the display-only `stamp_duty_kobo` estimate, 0 to the BridgePay entry) plus `"kind": "transfer"`, `"narration"` and `"fee_breakdown": { "tier": "tier_1" | "tier_2" | "tier_3" | null, "internal", "bank_fee_kobo", "vat_kobo", "bridgepay_fee_kobo", "total_kobo" }`. Valid 10 minutes.
  Fees follow the pricing sheet (`src/app/merchants/transfer-pricing.ts`). To the BridgePay entry: free up to ₦1,000, then ₦5. To any other bank: bank partner fee + 7.5% VAT on it + BridgePay fee, by the organisation's tier (transfers sent since Monday, Lagos time, counting this one: Tier 1 up to 100,000, Tier 2 up to 500,000, Tier 3 above). Tier 1 up to ₦1M is ₦10 + ₦0.75 + ₦5 = ₦15.75. Transfer list items carry the same `fee_breakdown` (`null` on older transfers).
- **Create** — `POST /merchant/transfers` (10 a minute)
  Header `X-Idempotency-Key`; body `{ "quote_id": "...", "pin": "1234" }`. Same response as creating a withdrawal, with `"kind": "transfer"`. A quote made by `/merchant/withdrawals/quote` is refused with `404`. The recipient's statement reads `<organisation name>: <narration>`, or `Transfer from <organisation name>` without a note.

### Merchant Transfer Requests

An `approver` can't send money but can ask for a transfer; a Super Admin (`owner`), `admin` or `treasurer` approves or declines it. Nothing is held while a request waits: approving prices it again (fees and limits as of then) and sends it as a normal transfer under the approving person's passcode. Requests lapse after 7 days. Someone can't approve their own request.

Request object: `{ "id", "status": "pending" | "approving" | "approved" | "declined" | "cancelled" | "expired", "amount_kobo", "purpose": { "id", "name" }, "beneficiary": { "bank_name", "bank_code", "account_name", "account_last4" }, "narration", "note", "requested_by": { "id", "name" }, "requested_by_me", "can_decide", "can_cancel", "decided_by": { "id", "name" } | null, "decided_at", "decline_reason", "transfer_id", "expires_at", "created_at" }`. `can_decide` is true for a pending request the signed-in person may approve or decline; `can_cancel` for the asker's own pending request.

- **Ask** — `POST /merchant/transfers/requests` (approver only, 10 a minute). First quote it with `POST /merchant/transfers/quote` as usual; then body `{ "quote_id": "...", "note": "Hall rent for December" }` (`note` optional, 200 characters). The quote is used up. Everyone who can approve gets a "Transfer waiting for approval" notification (`reference_type: "transfer_request"`). Other roles get `403` / `1004` (they send it themselves); an expired, used or someone else's quote is `400` / `5009`.
- **List** — `GET /merchant/transfers/requests?status=pending|all` (any staff member; default `all`, newest first, at most 100). `pending` includes `approving`.
- **Detail** — `GET /merchant/transfers/requests/:id`
- **Quote for approval** — `POST /merchant/transfers/requests/:id/quote` (Super Admin, admin or treasurer; 20 a minute). Prices the request now and confirms the recipient again; returns the transfer quote plus `request_id`. Confirming that quote with `POST /merchant/transfers` (passcode and `X-Idempotency-Key` as usual) approves and sends the request: it is claimed first, so two people approving at once can't both pay; if the confirmation fails before money moves (wrong passcode, over a limit), it goes back to `pending`. The asker gets "Transfer approved" with `reference_type: "withdrawal"`. `409` / `3003` if the request is no longer pending, or if the bank now gives the account a different name. `403` for the asker.
- **Decline** — `POST /merchant/transfers/requests/:id/decline` (Super Admin, admin or treasurer), body `{ "reason": "..." }` (optional, 200 characters). The asker is told, with the reason. `409` / `3003` if no longer pending.
- **Cancel** — `POST /merchant/transfers/requests/:id/cancel` (the asker, while pending). `409` / `3003` if no longer pending.

### Admin: Bank Logos

- **URL**: `/admin/banks/logos` (`GET`, admin roles)
- **Success Response**: `{ "data": { "by_code": { "000013": "/public/bank-logos/guaranty-trust-bank.png", ... }, "by_name": { "guaranty trust": "/public/bank-logos/guaranty-trust-bank.png", "gtbank": "...", ... } } }`
- The logo index the transfer bank lists use (`src/app/merchants/bank-logos.ts`), for screens that only know a bank's code or name. Look up by NIP code first, then by the name normalised as `normaliseBankName` does (lower case, `&` → `and`, punctuation removed, the words plc, limited, ltd, nigeria, nig, of, the, bank, banks, mfb, microfinance, company, co dropped). Paths are on this server: prefix them with the server origin, not `/api/v1`. No SafeHaven call.

### Admin: Merchants

- **URL**: `/admin/merchants?status=&search=&sector=&sub_sector=&staff_band=&volume_band=&state_code=&profile=complete|incomplete&page=&limit=` (`GET`), `/admin/merchants/:id` (`GET`), `/admin/merchants/overview?month=YYYY-MM` (`GET`)
- **Overview response** (admin dashboard "Giving" section; amounts in kobo, month defaults to the current Africa/Lagos month):
  ```json
  { "data": { "month": "2026-09", "organisations": { "total", "pending_approval", "active", "suspended", "deactivated" }, "gifts_this_month": { "count", "amount_kobo", "fee_kobo", "net_kobo" }, "gifts_all_time": { "count", "amount_kobo", "fee_kobo", "net_kobo" }, "payouts_this_month": { "count", "amount_kobo", "fee_kobo", "pending_count" }, "top_organisations": [ { "id", "name", "type", "donation_count", "raised_kobo" } ] } }
  ```
- **Business profile**: `GET /admin/merchants/profile-options` returns `{ sectors: { business: [...], non_profit: [...] }, staff_bands, volume_bands }` for the filters. The list filters by the profile's codes (`state_code` matches the head office or any branch), and each row carries `profile_summary: { sector_label, sub_sector_label, staff_band_label, monthly_volume_band_label, branch_count, complete }`. `GET /admin/merchants/:id` adds `profile`, the same object as `GET /merchant/profile`'s `profile`.
  `fee_kobo` on gifts is BridgePay's organisation-paid giving fee; `top_organisations` ranks by net raised, 5 at most. `needs_review: { withdrawals, donations }` counts money-movement records a person must settle.

### Admin Merchants: Fee Sweep

BridgePay's fees are swept from each organisation's SafeHaven sub-account to `SAFEHAVEN_REVENUE_ACCOUNT` **the moment they are earned**: as soon as each transfer or payout completes, and as soon as a gift carrying a BridgePay fee is credited (no minimum; narration `BridgePay fee for BPW-…` / `BPD-…`, the sweep's `source_reference` is that transfer or gift). Every 10 minutes a backfill retries anything that missed it (a sweep still open, SafeHaven busy, a refusal) for every organisation still owed, and on its first run catches up whatever the old daily sweep had not yet taken; an organisation owing nothing is passed over without asking SafeHaven. One sweep per organisation at a time (a lock), so the backfill and an instant sweep never take the same fee twice. Always on when `SAFEHAVEN_REVENUE_ACCOUNT` is set; never with SafeHaven mocked. A sweep takes the smaller of (a) fees earned (gift fees on credited gifts + BridgePay's part of completed transfer fees, `fee_breakdown.bridgepay_fee_kobo`) less earlier sweeps, and (b) SafeHaven's balance less purpose balances less transfers still in flight; skipped while a sweep is open or money is moving between pockets. Recorded (`BPS-…`) before the transfer; a definite refusal fails it, no answer holds it for review (counted as swept).

- **URL**: `/admin/merchants/:id/collection-account` (`GET`, SUPER_ADMIN / ADMIN / COMPLIANCE_LEAD / CUSTOMER_SERVICE) — why there is no account number yet: `{ state: ready|retrying|needs_attention, account_number, account_name, bank, attempts, max_automatic_attempts, last_attempt_at, next_retry_at, last_error, history: [{ at, outcome, error, environment }] }`. `history` is every request sent to SafeHaven for the account (from `safehaven_audit_logs`, without the request payload), newest first.
- **URL**: `/admin/merchants/:id/registration-number` (`PATCH`, SUPER_ADMIN / ADMIN) — body `{ "registration_number": "RC123456", "reason" }`: correct a mistyped CAC number before the collection account exists (SafeHaven refuses a wrong one with "No director match provided details"). Kept in `registration_number_changes`; the retry job then asks SafeHaven again within 10 minutes.
- SafeHaven sometimes refuses an account with HTTP 200 and only a message (e.g. `{ "statusCode": 200, "message": "No director match provided details" }`). That is treated as a refusal: nothing was created, the reply is kept in the history, and automatic retries stop until someone fixes the details.
- **URL**: `/admin/merchants/:id/collection-account/safehaven-candidates` (`GET`, SUPER_ADMIN / ADMIN) — read-only search of SafeHaven's sub-accounts (`GET /accounts?isSubAccount=true`, up to 5,000) made since about the sign-up and not used by any customer, assistant or organisation → `{ candidates: [{ safehaven_id, account_number, account_name, status, created_at, name_matches }], scanned, total, complete }`, name matches first.
- **URL**: `/admin/merchants/:id/collection-account/link` (`POST`, SUPER_ADMIN / ADMIN) — body `{ "safehaven_id" }`: links a sub-account SafeHaven already made, after reading it again by id; refused if it has no number, is closed, or belongs to someone else on BridgePay. Returns `{ account_number, account_name }`.
- **URL**: `/admin/merchants/:id/collection-account` (`POST`, SUPER_ADMIN / ADMIN) — ask SafeHaven again for the organisation's collection account (the app shows "Your account number is being set up" until it exists). Sign-up asks once; when that fails, a job retries every 10 minutes to 6 hours (doubling), up to 12 tries in all, always with the organisation's `account_reference`. Returns `{ "account_number", "account_name" }`; on failure SafeHaven's error, which is also kept on the organisation as `account_provision_error` (with `account_provision_attempts` and `account_provision_attempted_at`). 409 if a request went out less than a minute ago.
- **URL**: `/admin/merchants/:id/fee-sweep` (`POST`) — run one organisation's sweep now. Returns `{ "swept": false, "reason" }` or `{ "swept": true, "amount_kobo", "status", "reference" }`.
- **Revenue**: `GET /admin/revenue` (SUPER_ADMIN / ADMIN / FINANCE_MANAGER / FINANCE_ANALYST) → `{ "generated_at", "revenue_account_last4", "last_24h" | "last_7d" | "last_30d" | "all_time": { "customer_kobo", "customer_count", "bills_kobo", "bills_count", "business_kobo", "business_count", "total_kobo" }, "waiting": { "business_kobo", "business_minimum_kobo", "customer_kobo", "customer_count", "bills_kobo", "bills_count", "needs_review_count" }, "bills": { "count", "commission_kobo", "cashback_kobo", "bridgepay_kobo", "collected_kobo", "unrecorded_count" }, "businesses": [ { "id", "name", "earned_kobo", "collected_kobo", "waiting_kobo" } ], "recent": [ { "source": "customer" | "bill" | "business", "reference", "amount_kobo", "status", "name", "at" } ] }`. Collected = completed sweeps (`fee_sweeps` for customers, `merchant_fee_sweeps` for organisations), by `completed_at`; `reference` is the payment reference on the revenue account's statement. `customer_*` are transfer fees; `bills_*` are BridgePay's share of the commission on airtime, data, cable TV and electricity (also swept through `fee_sweeps`, told apart by the transaction). `bills` covers every completed bill: SafeHaven's commission, the customers' cashback, BridgePay's share, how much of it was collected, and `unrecorded_count`, the bills whose commission SafeHaven's record never showed.
- **Nightly fee collection** (no endpoint): BridgePay's fees (transfer and gift fees, BridgePay's share of bill commission, organisations' fees) are collected once a night at **1:00 am Africa/Lagos**. Only payments COMPLETED by then are collected; until then the fee is owed (held in the sub-account, in the wallet's `owed_kobo`, never spendable or shown, no history row). One transfer per customer per night (`fee_collections`), each listing the transactions it covered (`fee_sweeps` with `collection_id`). A refusal is retried the same day; an unclear answer goes to review. A completed payment reversed **before** collection: the owed fee is cancelled (`meta.fee_state: "cancelled"`) and the refund row includes it. Reversed **after**: `meta.fee_refund_due_kobo` is set and it appears under fee refunds due.
- **Owed fees**: `GET /admin/revenue/owed?user_id=&source=transfer|bill|gift&from=&to=&page=&limit=` (revenue roles) → paginated `{ "transaction_id", "user_id", "reference", "description", "type", "amount_kobo", "fee_kobo", "source", "completed_at" }` plus `total_kobo` and `users` (what the next collection will take).
- **Collections**: `GET /admin/revenue/collections?status=&trigger=nightly|manual&user_id=&from=&to=&page=&limit=` (revenue roles) → paginated `{ "user_id", "reference", "previous_references", "amount_kobo", "item_count", "fees_kobo", "bills_kobo", "trigger", "triggered_by", "status", "attempts", "next_attempt_at", "failure_reason", "completed_at", "events": [ { "at", "action", "by", "note" } ], "created_at" }`. `GET /admin/revenue/collections/:id` adds `lines: [ { "source_reference", "transaction_id", "amount_kobo", "status" } ]`. `POST /admin/revenue/collections/:id/retry` (SUPER_ADMIN / ADMIN / FINANCE_MANAGER) retries a `failed` one now.
- **Collect now**: `POST /admin/revenue/collect` `{ "user_id"?: string }` (SUPER_ADMIN / ADMIN / FINANCE_MANAGER) → `{ "started", "users", "collections", "amount_kobo", "retried", "businesses_started", "message" }`. Without `user_id`: every customer, and the organisations in the background. Also retries failed collections. Safe to repeat: a fee is collected once. `started: false` when a run is already going.
- **Fee refunds due**: `GET /admin/revenue/fee-refunds/due?user_id=&page=&limit=` (revenue roles) → paginated `{ "transaction_id", "user_id", "reference", "description", "type", "amount_kobo", "fee_kobo", "source", "reversed_at", "request" }` (`request` is the open fee refund, or null).
- **Fee refunds**: `GET /admin/revenue/fee-refunds?status=requested|rejected|processing|completed|failed|needs_review&user_id=&page=&limit=` (revenue roles). `POST /admin/revenue/fee-refunds` `{ "transaction_id", "note"? }` (SUPER_ADMIN / ADMIN / FINANCE_MANAGER) requests one (`409` if one is already open). `POST /admin/revenue/fee-refunds/:id/approve` `{ "note"? }` and `/reject` `{ "note" }` (SUPER_ADMIN / ADMIN only; `403` for your own request). Approval sends the fee from the revenue account to the customer (`BPT-FRF-…`); on SafeHaven's confirmation a history row `Fee refund: …` (`RFD-FEE-<reference>`, `status` `refunded`, `meta.fee_refund: true`) is written. `POST /admin/revenue/fee-refunds/:id/retry` (SUPER_ADMIN / ADMIN) resends a `failed` one. Every step is in `events`.
- **Roles**: `FINANCE_MANAGER` sees what `FINANCE_ANALYST` sees, and may collect now and request fee refunds; approving a fee refund is Admin / Super Admin only. Permissions: `VIEW_REVENUE` (analyst, manager, admin), `COLLECT_REVENUE`, `REQUEST_FEE_REFUND` (manager, admin), `APPROVE_FEE_REFUND` (admin).
- **Operations alerts**: emails `MERCHANT_OPS_ALERT_EMAILS` (links to `ADMIN_APP_URL/organisations/:id`) about transfers and fee sweeps in review, credits SafeHaven never confirmed, gifts in review and organisations waiting for approval: each new item within 15 minutes (once), and everything still open at 08:00 Lagos. `POST /admin/merchants/ops-alerts/summary` sends that summary now → `{ "open": <count> }`. Without addresses, or in development/staging, the email is only logged.
- **Transactions**: `GET /admin/merchants/:id/transactions?month=YYYY-MM` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE, read-only) — the organisation's payments received and transfers sent for a month (default this month).
- **Registration documents**: `GET /admin/merchants/:id/documents` → the organisation's list as above plus `history` (every upload, with `uploaded_by`, `reviewed_by`). `GET /admin/merchants/documents/:documentId/file` streams the file (`Content-Disposition: inline`). `PATCH /admin/merchants/documents/:documentId/review` `{ "decision": "approve" | "reject", "reason" }` (reason required to reject, shown to the organisation); approving needs a document `in_review`, rejecting works on `in_review` or `approved` (an approved copy sent back asks the organisation for a new one, e.g. a CAC record that later looks wrong); the organisation is notified. New uploads appear in the operations alerts ("Documents to check").
- The ledger below adds `fees: { "fees_earned_kobo", "fees_swept_kobo", "fees_unswept_kobo", "fee_sweeps": [ { "id", "reference", "amount_kobo", "status", "failure_reason", "created_at" } ] }` (last 10).

### Admin Merchants: Ledger & Review

Refund policy: refund only on a confirmed failure from the bank, never on "unknown"; pending payouts are status-queried at 1, 5, 15 then every 60 minutes for 24 hours, then parked as `NEEDS_REVIEW` with the money still reserved.

- **URL**: `/admin/merchants/:id/ledger` (`GET`) — `{ "reconciliation": { "ok", "purposes": [ { "purpose_id", "name", "balance_kobo", "expected_kobo", "diff_kobo" } ] }, "withdrawals_in_review": [ { "id", "reference", "purpose_name", "amount_kobo", "fee_kobo", "total_debit_kobo", "debited", "beneficiary": { "bank_name", "account_last4" }, "review_reason", "created_at" } ], "donations_in_review": [ { "id", "reference", "purpose_name", "amount_kobo", "net_kobo", "review_reason", "created_at" } ], "credits_unconfirmed": [ { "id", "reference", "claimed_amount_kobo", "payer_name", "status": "pending" | "unconfirmed", "attempts", "last_error", "created_at" } ] }`. `credits_unconfirmed` are webhook credits SafeHaven's statement has not (yet) shown; nothing was credited for them. `expected_kobo` = Σ credited net gifts − Σ debits that left the purpose.
- **URL**: `/admin/merchants/:id/ledger/repair` (`POST`) — body `{ "reason" }`; sets each purpose balance to `expected_kobo`, clears reviewed gifts, notifies the organisation. Audited in the server log with the admin id.
- **URL**: `/admin/merchants/withdrawals/:withdrawalId/resolve` (`PATCH`) — body `{ "action": "refund" | "complete", "reason" }`. Only for `NEEDS_REVIEW`/`PROCESSING`. `refund` returns amount + fee to the purpose when the debit had landed (`refunded_kobo` says how much); `complete` marks it paid.
- **Withdrawal statuses** now include `pending_debit` (record written, debit not yet applied — milliseconds unless the process died) and `needs_review`.
- **Auth Required**: Yes (SUPER_ADMIN / ADMIN)

### Admin: Approve Merchant

Sets the verified settlement account (SafeHaven name enquiry) and activates the organisation (MER-03).

- **URL**: `/admin/merchants/:id/approve`
- **Method**: `PATCH`
- **Request Body**: `{ "bank_code": "058", "bank_name": "Guaranty Trust Bank", "account_number": "0123456789", "account_name": "optional, mock mode only" }`

### Admin: Suspend Merchant

- **URL**: `/admin/merchants/:id/suspend`
- **Method**: `PATCH`
- **Request Body**: `{ "reason": "optional" }`

### Admin: Compliance Hold (Under Review)

Pauses an organisation's outflows while compliance re-checks it (e.g. a suspected borrowed or fake CAC). Status becomes `UNDER_REVIEW`: staff can still sign in, see balances, receive money into the account number, move between their own pockets and upload documents; transfers and withdrawals are refused with a "paused while BridgePay reviews your organisation" reason (`GET /merchant/withdrawals` → `transfers.can_transfer: false`). Public giving pages and pocket share links stop resolving while on hold. The reason is stored in `review_hold` for operations only; the organisation gets a generic notification.

- **URL**: `/admin/merchants/:id/review-hold` (`PATCH`) — body `{ "reason" }` (required). Only from `ACTIVE` or `PENDING_APPROVAL`.
- **URL**: `/admin/merchants/:id/review-hold/lift` (`PATCH`) — body `{ "note"?: "..." }`. Restores the status from before the hold (`ACTIVE` or `PENDING_APPROVAL`) and clears `review_hold`.
- **Auth Required**: Yes (SUPER_ADMIN / ADMIN / COMPLIANCE_LEAD)
- `GET /admin/merchants/:id` → `merchant.review_hold: { "reason", "by", "at", "previous_status" } | null`; `GET /admin/merchants/overview` → `organisations.under_review`.

### Merchant Notifications

The bell on Home. Organisation-wide notices (gift received, withdrawal completed/failed, organisation approved) plus personal ones (new-device sign-in). Generated by the ledger services; never block the action they describe.

- **URL**: `/merchant/notifications?page=&limit=` (`GET`), `/merchant/notifications/:id/read` (`PATCH`), `/merchant/notifications/read-all` (`PATCH`), `/merchant/notifications/clear` (`POST`, body `{ "ids"?: ["..."] }` up to 100; omit `ids` to clear everything you can see; returns `{ "cleared" }`). Clearing hides a notice for the staff member who cleared it only; an organisation-wide notice stays for the others, and cleared notices no longer count as unread. Listed notices carry `bank`: for a transfer notice (`reference_type: "withdrawal"`) the bank paid as `{ "name", "code", "logo_url" }` (`logo_url` a path on this server or null), otherwise `null`
- **Auth Required**: Yes (merchant access token)
- **Success Response** (list): paginated
  ```json
  { "data": { "docs": [ { "id", "type": "donation" | "withdrawal" | "account" | "security" | "system", "title", "message", "reference_type": "donation" | "withdrawal" | null, "reference_id", "read_at": null, "created_at" } ], "totalDocs", "page", "hasNextPage", "nextPage" } }
  ```
  `GET /merchant/dashboard` → `unread_notifications` is the unread count of the same set.

## 💲 Pricing

BridgePay's fee schedule lives in the database (`pricing_versions`), edited on the admin dashboard (Settings → Pricing) and read by every fee calculation (`src/app/pricing`, `merchants/transfer-pricing.ts`). Version 1 is seeded from the pricing sheet (`DEFAULT_SCHEDULE`); later versions are never overwritten by the code.

Every price on the pricing sheet (15 Dec 2026) is in the schedule, personal and business alike, including products not launched yet. Naira in kobo, US dollars in cents, rates in basis points (100 = 1%); bill shares in basis points of the commission (out of 10,000). The full shape and the sheet's figures are `PricingSchedule` / `DEFAULT_SCHEDULE` in `src/app/pricing/pricing-schedule.ts`. Sections:

- `inflow` — `bridgepay` (BridgePay's fee on money received: none) and `bank_partner_notice` (the bank partner's take, bands `{ up_to_kobo, fee_kobo, rate_bps }`, shown to customers only; SafeHaven takes it itself).
- `card_funding`, `payment_links.{ngn_transfer, ngn_card, usd}`, `tap_n_pay`, `cards.*`, `international.{papps, fintech_infra, swift, ach_rtp, fedwire, crypto}` — each a product fee `{ status, currency, flat_minor, rate_bps, min_minor, cap_minor | null }`. `payment_links.ngn_transfer` is the pay-link fee the payer pays (1.2%, capped at ₦1,000).
- `gift` — `{ status, rate_bps, cap_kobo }` (1%, capped at ₦500).
- `interbank_bridgepay_fee.{tier_1, tier_2, tier_3}` — BridgePay's fee by amount (the sheet: the same for every tier, ₦5–₦47); a tier whose bands stop short uses Tier 3's above its top.
- `bank_charge_estimate`, `stamp_duty` — estimates of SafeHaven's charges (held before a personal transfer, taken from the purpose on business transfers; the real charge from SafeHaven's answer is what is booked).
- `book_transfer` — free up to ₦5,000, then ₦10.
- `payment_assistant` — `{ status, tiers: [{ min, max | null, type: "flat" | "percent", fee }] (USD), vat_bps, assistant_commission_bps }`.
- `bills` — `{ status, cashback_enabled, default_customer_share_bps, categories.{airtime, data, cable, electricity}: { expected_commission_bps, customer_share_bps }, provider_overrides: { "airtime:mtn": bps } }`.
- `international.usd_via_banks` — `{ status, margin_bands: [{ up_to_cents, rate_bps }], vat_bps }`.
- `referral` — `{ first_rate_bps, first_months, second_rate_bps, ends_after_months }`, fixed on a referral when it starts (a change applies to new referrals only).
- `transfer_limits` — each tier's limits, in kobo: `tier_0`–`tier_3` (personal KYC tiers) and `business_1`–`business_3`, each `{ single_kobo, daily_kobo, max_balance_kobo | null }`. What every limit check and the apps' tier screens read.

`status` is `"active"` or `"coming_soon"`: coming-soon prices can be set ahead and are never charged.

- **No ceilings**: any price a Super Admin approves goes. The checks only refuse what can't be worked out: bands out of order or not open-ended where needed, negative amounts, rates over 100%, a cap below its minimum, one transfer above the daily limit, a limit of 0.
- **Older versions**: a version approved before 15 Dec 2026 lacks the newer sections; they are filled with what was charged then (the pay-link 1.7% / ₦10–₦200, the referral 6 + 12 months, and the bill split, Payment Assistant tiers and commission from the old settings). On a database priced that way the server proposes the 15 Dec 2026 sheet once (`proposed_by.id: "system"`), for a Super Admin to approve. A proposal that leaves a section out keeps the one in force.
- **Fees no longer set in settings**: `PATCH /settings/payment-request-fees`, `PATCH /settings/assistant-commission` and `PATCH /settings/{payment_request_fees | assistant_commission_rate | bill_commission_split}` answer `409` ("Fees are set on the Pricing page now"). The `GET`s still answer, from the schedule in force.
- **Two people**: a change is proposed (Admin, Super Admin) and approved by a *different* Super Admin; it takes effect at its start time or on approval. Approved versions are never edited; a change is a new version. Every fee breakdown records `pricing_version`.
- **Quotes keep their price**: a business transfer/payout quote (10 minutes) and a personal transfer started in the last 15 minutes are charged the fee they were shown; a gift sent with `expected_fee_kobo` that no longer matches is refused with `PRICE_CHANGED` (5011).
- Each server keeps the approved versions in memory, refreshed every 30 s and on approval; a scheduled version applies at its start time exactly. If the database can't be read the last good copy is kept (the code defaults before any), never zero.

### Pricing — Current (public)

- **URL**: `/pricing` (`GET`, no auth) → `{ "version", ...schedule }`. For the apps' fee information screens only; a customer always confirms a server quote.

### Admin Pricing

- `GET /admin/users` filters by `status`, `account_type` (`PERSONAL` | `BUSINESS`), `tier` (`0`–`6`), `kyc` (`verified` | `unverified`, the BVN/identity check) and when they joined (`startDate`, `endDate`: `YYYY-MM-DD`, both days included). `GET /admin/users/:id` (account info) returns `account_information.tier`.
- `GET /admin/users` also filters by where customers live: `country_code`, `state_code`, `lga_code`, `city` (a city code, or a typed city name, any case). Each row carries `location: { city, lga, state, country, country_code, state_code, lga_code, city_code, needs_confirmation } | null`.
- `GET /admin/users/locations` (SUPER_ADMIN, ADMIN, COMPLIANCE_LEAD, FINANCE_ANALYST, MARKETING_LEAD) — `?level=country|state|lga|city` (default `state`) and optional `country_code`, `state_code`, `lga_code` → `{ level, total, unknown, places: [{ code | null, name, count, typed }] }`, most customers first. Places from the lists are grouped by code; typed ones (`typed: true`) by name; `unknown` = customers with no place at that level.
- `GET /admin/users/:id?section=account_info` → `address_information` also has `lga`, `formatted` and `needs_confirmation`.

- `GET /admin/pricing` (SUPER_ADMIN, ADMIN, FINANCE_ANALYST) → `{ current: { version, schedule, effective_from }, scheduled: [version], pending: version | null, history: [version], defaults: schedule }`. A version: `{ id, version, status: "pending" | "approved" | "rejected" | "cancelled", schedule, legacy, effective_from, note, proposed_by: { id, email }, decided_by, decided_at, decision_reason, created_at }` (`legacy`: approved before the 15 Dec 2026 sections; its missing ones are shown as they were charged).
- `POST /admin/pricing` (SUPER_ADMIN, ADMIN) — `{ "schedule": {…}, "effective_from"?: ISO date, "note": "why" }`. Invalid → `400` with `details.validationErrors.schedule: [messages]`. One change in review at a time (`409`).
- `POST /admin/pricing/:id/approve` (SUPER_ADMIN, not the proposer → `403`).
- `POST /admin/pricing/:id/reject` (SUPER_ADMIN) — `{ "reason" }`.
- `POST /admin/pricing/:id/cancel` — a pending change (its proposer or a Super Admin) or an approved one not yet in force (Super Admin).

## 💝 Giving (consumers → organisations)

Consumer-app endpoints for giving to a merchant organisation. A gift is a SafeHaven
book transfer from the donor's sub-account to the organisation's, recorded as a
`BOOK_TRANSFER` DEBIT transaction for the donor and a donation for the organisation.
The donor pays BridgePay's fee on top of the gift (1%, capped at ₦200, pricing sheet "InApp payments to NGOs & Religious Org"); the organisation gets the whole gift. The fee stays in the donor's sub-account as owed to BridgePay until the consumer fee sweep moves it to `SAFEHAVEN_REVENUE_ACCOUNT`. Amounts are kobo.

### Giving: Fee

What a gift costs the donor, for the confirm step. The apps show this; they never work the fee out themselves.

- **URL**: `/giving/fee?amount_kobo=`
- **Method**: `GET`
- **Auth Required**: Yes (user access token)
- **Success Response**: `{ "data": { "amount_kobo": 500000, "fee_kobo": 5000, "total_kobo": 505000, "pricing_version": 1 } }`

### Organisation Types

The kinds of organisation BridgePay accepts, with display labels. One source for the merchant registration picker and the consumer app's search rows.

- **URL**: `/organisation-types`
- **Method**: `GET`
- **Auth Required**: No
- **Success Response**:
  ```json
  { "data": [ { "value": "business", "label": "Profit / Business", "detail_placeholder": "e.g. Retail shop, Restaurant, Logistics" }, { "value": "non_profit", "label": "Non-profit / Religious organisation", "detail_placeholder": "e.g. Church, Mosque, NGO, Foundation" } ] }
  ```
  `value` is what `POST /merchant/register` accepts as `organisation.type`. `detail_placeholder` is the example text for the free-text `organisation.type_detail` field that goes with it. Organisations registered under the old six types (church, mosque, ngo, foundation, school, other) are moved to `non_profit` at server start, with the old label as their `type_detail`.

### Giving: Search Organisations

- **URL**: `/giving/organisations?search=&category=&page=&limit=`
- **category** (optional): `religious` (churches, mosques and other faith organisations, recognised from their description or name) or `ngo` (every other non-profit).
- **Method**: `GET`
- **Auth Required**: Yes (user access token)
- **Success Response**: paginated `{ docs: [ { "id", "name", "type": "non_profit", "type_label": "Church", "logo_url", "location": "Ikeja, Lagos" } ], totalDocs, page, ... }` — only approved **non-profit** organisations with a collection account. A business collects payments, not gifts, so it is never listed.

### Giving: Organisation Detail

- **URL**: `/giving/organisations/:id`
- **Method**: `GET`
- **Auth Required**: Yes
- **Success Response**: `{ "id", "name", "type", "type_label", "logo_url", "location", "purposes": [ { "id", "name", "icon", "color", "is_default" } ] }`
- A business answers `404` here and on `POST /giving`, the same as an organisation that does not exist.

### Giving: Give

The wallet is debited the gift plus its fee (`GET /giving/fee`); the response adds `fee_kobo` and `total_kobo`. Send `expected_fee_kobo` (the fee the donor was shown): if prices changed since, the gift is refused with `409` `PRICE_CHANGED` (5011) and `details: { fee_kobo, total_kobo }` instead of charging a different fee.

Confirmed with the donor's transaction PIN and subject to their KYC-tier single/daily limits. Minimum ₦10.

- **URL**: `/giving`
- **Method**: `POST`
- **Auth Required**: Yes
- **Headers**: `X-Idempotency-Key` (required, 8–128 chars) — the same key returns the original gift.
- **Request Body**:
  ```json
  {
    "organisation_id": "...", "purpose_id": "...", "amount_kobo": 500000,
    "anonymous": false, "share_email": false, "message": "For the building fund", "pin": "1234"
  }
  ```
  `anonymous` hides the donor's name from the organisation (NFR-24); `share_email` lets the organisation see the donor's email (MER-31).
- **Errors** (among others): `INSUFFICIENT_FUNDS` 5002 when the available balance can't cover the gift, with `details: { available_kobo, shortfall_kobo, flexible_saved_kobo }`. Savings are never used.
- **Balance**: the donor's SafeHaven balance is read first, then the gift is held (guarded) and sent; on Completed the hold is captured, on a definite failure released (the money never left), with no definite answer it stays held for the recovery job.
- **Success Response**:
  ```json
  {
    "status": "success", "message": "Gift sent",
    "data": { "id", "reference": "BPD-…", "donation_reference": "BPD-…", "organisation": { "id", "name" }, "purpose": { "id", "name" }, "amount_kobo": 500000, "anonymous": false, "status": "completed", "created_at" }
  }
  ```
- **Errors**: `401` wrong PIN · `400` insufficient balance / over tier limit · `502` bank transfer failed (hold released, balance unchanged) or no definite answer (held) · `503` SafeHaven balance unavailable · `404` organisation not approved or purpose not found.

## 🧾 Bills (electricity, airtime, data, cable TV)

Paid from the wallet through SafeHaven. `type` is `electricity`, `airtime`, `data` or `cable`. All routes need a JWT.

- `GET /bills/categories?type=` lists providers.
- `GET /bills/categories/:id/products?type=` lists data and cable TV plans.
- `POST /bills/verify` with `{ type, category_id, customer_number }` checks a meter or smart card. Returns `customer_name`, `address`, `vend_type`, `min_amount_kobo`, `max_amount_kobo`.
- `POST /bills/pay` with `{ type, category_id, customer_number, amount_kobo, bundle_code?, pin }` and an `X-Idempotency-Key` header. Returns `status` (`completed`, `processing` or `failed`) and `token` for prepaid electricity.
- `GET /bills/payments/:reference` returns one of your payments.

The amount is held first. It is released only if SafeHaven refuses the payment or shows the money is safe. A payment with no clear answer stays `processing`, is rechecked automatically, and goes to review after 24 hours.


### Bill commission (record only)

SafeHaven publishes a `providerCommission` per provider (e.g. MTN airtime 3.5%) and its transaction record shows `transactionAmount` (face value), `debitedAmount` (what left the customer's account) and `transactionFee`. When a bill completes, the server reads that record and saves on the transaction `meta.provider_amounts` (SafeHaven's raw figures), `meta.provider_debited_kobo` and `meta.provider_commission_kobo` (face value not debited, worked out as a ratio since SafeHaven doesn't document units). The provider's rate at payment time is in `meta.provider_commission`; it is never sent to the app. Nothing here moves money.

- **Split** (setting `bill_commission_split`, `PATCH /settings/bill_commission_split`, ADMIN / SUPER_ADMIN): `{ "enabled": false, "customer_share": 0.5, "overrides": { "airtime": 0.4, "airtime:MTN": 0.3 } }`. `customer_share` is the customer's part of the commission (cashback, 0–1); the rest is BridgePay's. Overrides by bill type or `type:provider identifier` (most specific wins). Off by default. When on, a completed bill's *actual* commission is shared: the cashback simply stays in the customer's balance, BridgePay's share is captured as owed (`meta.bill_bridgepay_share_kobo` with `meta.fee_sweep_tracked`; deliberately not in `fee_kobo`, which the app shows as a fee) and the consumer fee sweep moves it to `SAFEHAVEN_REVENUE_ACCOUNT`. The cashback is saved as `meta.bill_cashback_kobo`. BridgePay's share comes out of the commission, so the customer never pays more than the face value; if SafeHaven debits the full amount nothing is taken.
- **URL**: `/bills/quote?type=&category_id=&amount_kobo=` (`GET`, customer JWT) → `{ amount_kobo, fee_kobo, cashback_kobo, net_cost_kobo, estimated: true }` for the confirm screen (the commission and BridgePay's share are never sent to the app), from SafeHaven's published commission (`providerCommission`). All zero while the split is off.
- **URL**: `/admin/bills/commission?month=YYYY-MM` (`GET`, SUPER_ADMIN / ADMIN / FINANCE_ANALYST) → `{ month, totals: { bills, face_value_kobo, recorded_bills, commission_kobo }, providers: [{ bill_type, provider, bills, face_value_kobo, recorded_bills, recorded_face_value_kobo, debited_kobo, commission_kobo, safehaven_rate_percent }] }` for completed bills in that Lagos month (this month by default). Bills paid before recording started count in `bills` but not in `recorded_bills`.

## 🐷 Savings (goals)

Savings goals ("Save"; each plan is a **Goal**, either **Flexible** or **Locked**) are ledger buckets inside the user's own SafeHaven sub-account; there's no second account. `wallet.balance` (and the dashboard's `naira_balance`) is the **available** balance; the dashboard's `lock_balance` is the total in goals. Moves between the wallet and a goal are ledger-only: instant, free, no SafeHaven call. Money leaving a goal only goes to the user's own wallet. Full design: `SAVINGS_IMPLEMENTATION_PLAN.md`.

- **Base**: `/api/v1/savings` · **Auth**: Bearer (JwtGuard) · amounts in **kobo**.
- **Switches**: none. Savings is on for everyone (`GET /savings/config` always returns `enabled: true`); only the KYC tier limits creating goals, deposits and turning auto-save on. `SAVINGS_ENABLED` / `SAVINGS_ALLOWLIST` were removed, so `SAVINGS_NOT_ENABLED` (5104) is no longer returned.
- **PIN**: `pin` (4 digits) is required to create, add money, withdraw, break, delete, and turn auto-save on or change it. Checked like the transfer PIN (`401` on a wrong PIN).
- **Idempotency**: `X-Idempotency-Key` (8–128 chars) is required on every `POST` that moves money or creates a goal. A retry with the same key returns the first result and never moves money twice.
- **Transactions**: every completed move writes **one** row in the transactions table, with `reference` = the move's `BPV-…` reference, `meta.channel = "Savings"` and `meta.savings_plan_id`, `plan_name`, `plan_type`, `move_kind`:

  | Move | `type` | `mode` |
  |---|---|---|
  | Add money / auto-save (`meta.auto_save`) | `savings-deposit` | DEBIT |
  | Withdraw / maturity payout (`meta.matured`) / withdraw all & delete (`meta.plan_closed`) | `savings-withdrawal` | CREDIT |
  | Early withdrawal from a Locked goal (kind `BREAK`): `amount` = the amount taken out, no fee (`fee.total_bridgepay` 0; goals broken before 14 Nov 2026 show their old penalty here) | `savings-break` | CREDIT |

  These rows are excluded from inflow/outflow, the daily transfer limit and admin volume/counts.
- **Errors**: `SAVINGS_LOCKED` 5101 (Locked goal before maturity; `details.maturity_at`) · `SAVINGS_PLAN_LIMIT` 5102 · `SAVINGS_MIN_AMOUNT` 5103 (`details.min_kobo`) · `SAVINGS_NOT_ENABLED` 5104 · `SAVINGS_QUOTE_EXPIRED` 5105 · `SAVINGS_PLAN_NOT_EMPTY` 5106 · `INSUFFICIENT_FUNDS` 5002 with `details: { available_kobo, shortfall_kobo, flexible_saved_kobo }` (also returned by transfer initiate and confirm, payment request wallet funding and gifts).
- **Socket**: after each move, `balance_update` (wallet) and `savings_update` `{ plan_id, kind, reference, plan_balance_kobo, plan_status, wallet_balance_kobo }`.
- **Notifications**: `activity_type: "savings"`, `reference_type: "savings_plan"`, `reference_id` = goal id (goal created, money saved, auto-save done/skipped/paused, goal matured, goal broken early).

**Goal object** (every endpoint that returns a goal):
```json
{ "id", "name", "icon", "color", "type": "FLEXIBLE" | "FIXED", "type_label": "Flexible" | "Locked",
  "status": "ACTIVE" | "MATURED" | "BROKEN" | "CLOSED", "balance_kobo", "target_kobo", "progress_pct",
  "start_at", "maturity_at", "days_left", "is_locked", "penalty_bps", "terms_version",
  "auto_save": { "enabled", "amount_kobo", "frequency": "DAILY" | "WEEKLY" | "MONTHLY", "day", "next_run_at", "last_run_at", "skipped_in_a_row" },
  "actions": { "can_deposit", "can_withdraw", "can_break", "can_delete" },
  "early_withdrawal": { "used", "at", "amount_kobo", "max_kobo" },
  "move_in_flight", "matured_at", "broken_at", "closed_at", "created_at" }
```
**Move object**: `{ "id", "reference": "BPV-…", "plan_id", "kind": "DEPOSIT" | "AUTO_SAVE" | "WITHDRAWAL" | "BREAK" | "MATURITY_PAYOUT", "direction": "in" | "out", "amount_kobo", "penalty_kobo", "wallet_change_kobo", "status", "failure_reason", "initiated_by", "created_at", "completed_at" }`.
**Money-move response** (deposit, withdraw, break): `{ "move": <move>, "plan": <goal>, "available_kobo" }`.

### Savings: Config
- **URL**: `/savings/config` (`GET`) → `{ "enabled", "types": [ { "type", "label" } ], "lock_day_options": [30, 60, 90, 180, 365], "min_lock_days", "max_lock_days", "penalty_bps" (0), "penalty_min_kobo" (0), "early_withdrawal_max_pct" (50), "min_move_kobo", "max_open_plans", "min_kyc_tier", "auto_save": { "frequencies", "run_hour_lagos", "pause_after_skips" }, "terms": { "version", "text" } }`. The apps show savings only when `enabled` is true and never hardcode these values. The terms text is a draft until approved.

### Savings: Summary
- **URL**: `/savings/summary` (`GET`) → `{ "available_kobo", "flexible_kobo", "fixed_kobo", "total_saved_kobo", "active_plans" }`.

### Savings: List Goals
- **URL**: `/savings/plans?status=open|all|ACTIVE|MATURED|BROKEN|CLOSED&page=&limit=` (`GET`), default `open` (ACTIVE + MATURED). Paginated `docs` of goal objects.

### Savings: Create Goal
- **URL**: `/savings/plans` (`POST`), `X-Idempotency-Key` required, throttled 10/min.
- **Body**: `{ "pin", "name" (≤40), "type": "FLEXIBLE" | "FIXED", "target_kobo" (required, ≥ min_move_kobo, ₦100), "icon"?, "color"? ("#RRGGBB"), "initial_amount_kobo"?, "auto_save"?: { "enabled", "amount_kobo", "frequency", "day"? } }`. `FIXED` also needs one of `"lock_days"` (from config) or `"maturity_date": "YYYY-MM-DD"` (30 days to 5 years ahead), plus `"accept_terms": true` and `"terms_version"` = the config version. The lock counts from creation; the goal matures at 00:00 Lagos on its date.
- **Response** `201`: goal object + `"initial_deposit": <move> | null`.
- **Errors**: `SAVINGS_PLAN_LIMIT` (10 open goals), `SAVINGS_MIN_AMOUNT` (₦100), `INSUFFICIENT_FUNDS`, `400` validation, `403` KYC tier below 1 or account not active.

### Savings: Get Goal
- **URL**: `/savings/plans/:id` (`GET`) → goal object. Only the owner's goals; otherwise `404`.

### Savings: Update Goal
- **URL**: `/savings/plans/:id` (`PATCH`) — `{ "name"?, "target_kobo"? (changes it; ≥ min_move_kobo; a target cannot be removed, null is rejected), "icon"?, "color"?, "auto_save"?, "pin"? }`. Turning auto-save on or changing it needs `pin` (`PIN_REQUIRED` otherwise); `{ "auto_save": { "enabled": false } }` needs no PIN. Auto-save runs at 08:00 Lagos (WEEKLY `day` 0–6, MONTHLY `day` 1–28); a short wallet skips that run and notifies, and 3 skips in a row pause it.

### Savings: Add Money
- **URL**: `/savings/plans/:id/deposits` (`POST`), `X-Idempotency-Key` — `{ "amount_kobo", "pin" }`. Active goals only (a Locked goal takes top-ups until maturity; the date does not move). Response: money-move response.

### Savings: Withdraw
- **URL**: `/savings/plans/:id/withdrawals` (`POST`), `X-Idempotency-Key` — `{ "amount_kobo", "pin" }`. Flexible goals, or Locked goals once matured; a Locked goal before maturity → `SAVINGS_LOCKED`. The ₦100 minimum does not apply when the amount empties the goal.

### Savings: Early Withdrawal Limits (break-quote)
- **URL**: `/savings/plans/:id/break-quote` (`GET`) → `{ "balance_kobo", "min_kobo", "max_kobo", "max_pct": 50, "penalty_kobo": 0, "stays_locked_kobo", "maturity_at" }`. Read only; nothing is stored. `max_kobo` = 50% of the balance, rounded down. Already used → `SAVINGS_LOCKED`; less than ₦100 available to take → `INVALID_TRANSACTION`.

### Savings: Early Withdrawal (break)
- **URL**: `/savings/plans/:id/break` (`POST`), `X-Idempotency-Key` — `{ "amount_kobo", "pin" }` (`quote_id` from older apps is ignored). A Locked goal allows **one** early withdrawal before maturity, of any amount from ₦100 up to 50% of its balance, with **no fee** (savings earns no interest). The goal stays `ACTIVE` and locked; the rest is paid out in full at maturity, and the user can keep adding money. The limit and "once" are checked in the same database update that takes the money, so two requests at once can't both succeed. Over the limit → `INVALID_TRANSACTION` with `details.max_kobo`; already used → `SAVINGS_LOCKED`.

### Savings: Delete Goal
- **URL**: `/savings/plans/:id` (`DELETE`) — `{ "pin", "withdraw_remaining"? }`. An empty goal closes. With money: `withdraw_remaining: true` moves it to the wallet first, then closes ("Withdraw all & delete", Flexible or matured only); without it → `SAVINGS_PLAN_NOT_EMPTY`; a Locked goal with money before maturity → `SAVINGS_LOCKED`. A closed goal keeps its history. Response: goal object + `"withdrawal": <move> | null`.

### Savings: Goal History
- **URL**: `/savings/plans/:id/moves?page=&limit=` (`GET`) — paginated move objects, newest first, including failed moves (e.g. a skipped auto-save).

### Admin: User Savings
- **URL**: `/admin/users/:id/savings` (`GET`, SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) → `{ "available_kobo", "master_kobo", "master_synced_at", "saved_kobo", "held_kobo", "owed_kobo", "ledger_initialised", "flexible_kobo", "fixed_kobo", "total_saved_kobo", "active_plans", "unswept_penalties_kobo", "unswept_fees_kobo", "plans": [<goal>], "recent_moves": [<move>] }`. `available = master − saved − held − owed` (may be negative: SafeHaven holds less than savings + holds + owed). The `bank_info` section of `/admin/users/:id` returns, in naira, `balance` (available), `master_balance`, `master_synced_at`, `saved_balance`, `saved_flexible`, `saved_locked`, `held_balance`, `owed_balance`, `total_balance` (= master) and `ledger_initialised`.
- **URL**: `/admin/users/:id/wallet/sync` (`POST`, SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) — reads the user's SafeHaven balance now and returns the wallet components: `{ "wallet_id", "user_id", "master_kobo", "saved_kobo", "held_kobo", "owed_kobo", "available_kobo", "master_synced_at", "master_version", "initialised", "synced", "fetched_from_safehaven", "mocked", "error", "active_holds": [{ "reference", "amount_kobo", "kind", "status", "created_at" }] }`. `synced: false` with `error` means SafeHaven couldn't be read and the stored master was kept. A wallet not yet on the ledger model is filled in by this call. 404 if the user has no wallet.

### Admin: Ledger Reconciliation
- Daily at 03:00 Lagos (always on; skipped only when SafeHaven is mocked): per user, SafeHaven balance vs wallet + savings + unswept penalties + unswept transfer fees + transfers in flight; any difference is logged as an error.
- **URL**: `/admin/savings/reconciliation?status=match|mismatch|skipped|error&page=&limit=` (`GET`, SUPER_ADMIN / ADMIN) → paginated `{ "user_id", "run_date", "status", "safehaven_kobo", "master_kobo", "wallet_kobo", "saved_kobo", "plans_kobo", "held_kobo", "holds_kobo", "owed_kobo", "expected_owed_kobo", "unswept_penalties_kobo", "unswept_fees_kobo", "in_flight_kobo", "pending_credits_kobo", "difference_kobo", "master_corrected", "note" }`. A `mismatch` is any of: `difference_kobo` (= SafeHaven − master) ≠ 0 (a missed webhook; the check then syncs master, `master_corrected: true`), `saved_kobo ≠ plans_kobo` (Σ goals), `held_kobo ≠ holds_kobo` (Σ open balance holds), `owed_kobo ≠ expected_owed_kobo` (unswept fees + penalties from the sweep records), or an available balance below zero; `note` lists them. `wallet_kobo` is the available balance. `pending_credits_kobo` (credits whose row waits for the statement) is informational.
- **URL**: `/admin/savings/reconciliation/users/:id` (`POST`, SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) — reconcile one user now (records the result; moves no money).

### Admin: Held Transfers (consumer)
- Bank and book transfers holding the sender's money while SafeHaven's answer is awaited (status `processing`). `meta.needs_review = true` once there's been no final status for 24 hours, or a request was interrupted around the wallet debit.
- **URL**: `/admin/transfers/held?needs_review=&page=&limit=` (`GET`, SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE read-only; resolving stays admin-only) → paginated transactions, oldest first. Useful `meta` fields: `held_kobo`, `safehaven_charge_hold_kobo`, `safehaven_session_id`, `outcome_unknown`, `status_checks`, `review_reason`.
- **URL**: `/admin/transfers/:id/resolve` (`POST`, SUPER_ADMIN / ADMIN) — `{ "outcome": "completed" | "failed", "note" }` after checking the transfer with SafeHaven. `completed` books it as paid (charges, book-transfer recipient credit, fee sweep); `failed` refunds the held amount. Refused unless the transfer is still held. Logged with the admin id and stored on the transaction (`meta.resolved_by`, `meta.resolution_note`).

### Admin: Consumer Fee Sweeps
- Each completed consumer transfer's BridgePay fee is swept from the user's SafeHaven sub-account to `SAFEHAVEN_REVENUE_ACCOUNT` (or `SAFEHAVEN_DEBIT_ACCOUNT`), recorded in `fee_sweeps` first (reference `BPT-SWP-…`, ignored by the webhook). Statuses `pending`, `processing`, `completed`, `failed` (refused; retried every 10 minutes with backoff, 6 attempts, then left for a person; a retry uses a fresh reference), `needs_review` (no definite answer; counted as swept). Until a sweep takes it, the fee counts as "unswept" in the savings ledger rule. Always on.
- **URL** (per-transfer sweeps from before nightly collections): `/admin/fee-sweeps?status=&user_id=&page=&limit=` (`GET`, SUPER_ADMIN / ADMIN) → paginated `{ "user_id", "source_reference", "transaction_id", "reference", "previous_references", "amount_kobo", "status", "attempts", "next_attempt_at", "provider_session_id", "failure_reason", "status_checks", "completed_at", "created_at" }`, newest first.
- **URL**: `/admin/fee-sweeps/:id/retry` (`POST`, SUPER_ADMIN / ADMIN) — retries a `failed` sweep now, whatever its attempt count. Returns the updated record.

### Admin: Resolve Stuck Savings Move
- **URL**: `/admin/savings/moves/:id/resolve` (`POST`, SUPER_ADMIN / ADMIN) — `{ "action": "resume" | "fail", "note" }`. `resume` finishes the move's remaining steps (safe to repeat); `fail` closes a move none of whose money legs ran. Logged with the admin id and stored on the move.

### Admin: Held Customer Credits
- Credit webhooks waiting for (or never given) SafeHaven statement confirmation. Statuses: `pending`, `confirmed`, `unconfirmed` (not on the statement within 24 hours; nothing credited), `duplicate` (the statement line was already credited), `needs_review` (a booking was interrupted; check the wallet against SafeHaven). `unconfirmed` and `needs_review` are emailed to `MERCHANT_OPS_ALERT_EMAILS` with the merchant alerts, together with customer wallets below zero.
- **URL**: `/admin/consumer-credits?status=&user_id=&page=&limit=` (`GET`, SUPER_ADMIN / ADMIN) → paginated `{ "user_id", "account_number", "reference", "payment_reference", "session_id", "claimed_amount_kobo", "status", "attempts", "next_check_at", "last_error", "statement_entry_id", "confirmed_amount_kobo", "confirmed_fee_kobo", "confirmed_at", "transaction_id", "created_at" }`, newest first.
- **URL**: `/admin/consumer-credits/:id/recheck` (`POST`, SUPER_ADMIN / ADMIN) — looks for a `pending` or `unconfirmed` credit on the statement now and credits the wallet if found (once; safe to repeat). Returns the updated record. Other statuses are returned unchanged.


- No early-break fee, and no penalty sweep: the daily sweep and `SAVINGS_PENALTY_SWEEP_ENABLED` were removed (no goal was broken while a penalty applied). The sweep records and `BPT-SVP-…` webhook skip remain only so historical data reads correctly.

## 🟡 Referral & Commission

Terms (pricing sheet, `referral-terms.ts`): the referrer earns a share of BridgePay's fee on the referred account's **interbank** transfers and **payment assistance**, while that user is **Tier 2 or 3**: the Pricing page's `referral` rates (15 Dec 2026 sheet: 10% for months 1–12 after the referral starts, the referee's first transfer or completed payment request, then 5% until month 24, then nothing). Referrals started before then keep 10% for 6 months, then 5% until 12. One rate for every referrer. Running referrals were moved onto these dates at server start (`ReferralTermsMigration`).

**Businesses** (business app) take part both ways, with the same codes and terms:
- Every organisation gets its own `referral_code` at sign-up (`POST /merchant/register` accepts an optional `referral_code`: a person's code or another business's). Codes are unique across people and businesses; any code works at either sign-up.
- A referral records `referrer_type` and `referee_type` (`user` | `merchant`). A referred **business** earns its referrer commission on its completed **interbank** transfers and settlement payouts (not BridgePay to BridgePay) while its account is **Level 2 or 3** at SafeHaven. Its first such transfer starts the referral. Commission is paid once the transfer's fee reached the revenue account (the merchant fee sweep, which now runs per transfer, emits `referral.merchant.fees.collected` when its sweeps cover every fee earned), at most once per transfer.
- A **business referrer** is paid into its own SafeHaven account (`BPT-COM-…`); the credit is booked into its General pocket as a `COMMISSION` (shown as "BridgePay referral commission"). A person is paid into their wallet as before.
- **Referral link**: both dashboards return `referral_link`: `https://www.bridgepay.com.ng/r/<code>` for a person (opens the BridgePay app) and `/rb/<code>` for a business (opens BridgePay Business); origin overridable with `REFERRAL_LINK_ORIGIN`, `null` when there is no code. The website page opens the app if installed (universal / app links), else sends a phone through `GET /referral/go/:code` to its store, and offers a computer the web sign-up (`https://app.bridgepay.com.ng/signup?ref=<code>`, which pre-fills the code; `?code=` works too).
- `GET /referral/go/:code?app=personal|business` (public, 30/min): notes the click (code, app, phone platform, client IP; kept 7 days in `referral_clicks`) and redirects (302): Android → Play Store with `referrer=ref%3D<code>` (the app reads it back with the Play install referrer), iPhone → App Store, computer → web sign-up with the code. An unknown code still redirects, without a code.
- `POST /referral/install-claim` (public, 10/min) `{ "app": "personal" | "business" }` → `{ "referral_code": "bpfo29" | null }`: an iPhone app's first launch; the newest unclaimed iPhone click for that app from the same IP in the last 2 hours, claimed once.
- Earnings carry `referee_name` (a person's first name and initial, or the business's name), also returned by `GET /referral/earnings`.
- **Payment assistance** earns too (pricing sheet: "Commission applies for all interbank transfers and payment assistance"): when a referred **person** (Tier 2 or 3) has a payment request **completed** (by them, the 24-hour auto-complete, or staff), the referrer earns the same rate on the request's **service fee** (not VAT, not the amount paid on the website). It is paid from `SAFEHAVEN_PR_REVENUE_ACCOUNT` (where the service fee went), at most once per request, and a completed request also starts a referral's clock. Each earning carries `source`: `"transfer"` or `"payment_request"` (then `transaction_id` is the payment request's id).

### Merchant Referrals (business app)

- `GET /merchant/referrals` (merchant JWT) → `{ "referral_code", "referral_link", "total_referrals", "active_transactors", "total_commissions_earned_kobo" }`.
- `GET /merchant/referrals/earnings?page=&limit=` → as `GET /referral/earnings`.

### Admin — Referral codes

People from before the referral engine and businesses from before business referrals have no code. SUPER_ADMIN / ADMIN; an existing code is never changed.
- `POST /admin/referral-codes/users/:id` → `{ "referral_code" }`
- `POST /admin/referral-codes/merchants/:id` → `{ "referral_code" }`
- `POST /admin/referral-codes/missing` → `{ "users": <created>, "merchants": <created> }` (one click for everyone without one).

### Referral — Get Dashboard

Returns the user's referral code, stats, and current commission balance.

- **URL**: `/referral/dashboard`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Referral dashboard retrieved successfully",
    "data": {
      "referral_code": "bp3x9k",
      "referral_link": "https://app.bridgepay.com.ng/signup?ref=bp3x9k",
      "total_referrals": 5,
      "active_transactors": 3,
      "total_commissions_earned_naira": 125.50,
      "commission_balance_naira": 45.00,
      "_links": {
        "earnings": { "href": "/api/v1/referral/earnings", "method": "GET" }
      }
    }
  }
  ```

### Referral — Get Earnings History

Returns a paginated list of individual commission credits.

- **URL**: `/referral/earnings`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Query Params**: `page` (default: 1), `limit` (default: 20)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Earnings retrieved successfully",
    "data": {
      "earnings": [
        {
          "transaction_id": "...",
          "commission_naira": 0.50,
          "bridgepay_fee_naira": 5.00,
          "rate": 0.10,
          "period": "hot",
          "created_at": "2026-05-01T10:00:00Z"
        }
      ],
      "meta": {
        "totalDocs": 12,
        "limit": 20,
        "totalPages": 1,
        "page": 1,
        "pagingCounter": 1,
        "hasPrevPage": false,
        "hasNextPage": false,
        "prevPage": null,
        "nextPage": null
      },
      "_links": {
        "self": {
          "href": "https://api.bridgepay.com.ng/api/v1/referral/earnings",
          "method": "GET"
        }
      }
    }
  }
  ```



---

## 🟣 Admin Management & Authentication

### Referral tracker

`GET /admin/users/:id/referrals` (Super Admin, Admin, Customer Support) returns `{ referral_code, referred_by, referrals }`. `referred_by` is the person or company whose code the customer signed up with (`name`, `username`, `account_type` PERSONAL/BUSINESS, `code_used`, `referrer_tier`, `referral_status`, `referred_at`), or `null`. `referrals` has `total`, `active`, `total_earnings_kobo` and the 20 most recent people they referred. No contact details are included.

### Identity numbers (BVN / NIN)

Every staff response masks a BVN or NIN to its first and last three digits (`223*****901`): the customer list and detail, the CSV export, and the payment assistant list and detail.

- **Reveal the full number**: `GET /admin/users/:id/identity-number` or `GET /admin/assistants/:id/identity-number`, Super Admin, Admin and Compliance Lead only, 10 a minute. Returns `{ identity_type, identity_number }`.
- Each reveal is written to `system_audit_logs` (who, when, IP, browser) before the number is returned; if that record can't be written, nothing is shown.

### One account per BVN/NIN

A person may hold one personal, one business (organisation member) and one payment assistant account. Sign-up refuses a second account of the same kind:

- **Same BVN/NIN**: checked at `POST /auth/register/identity`, `POST /merchant/register/identity` and assistant `complete` (before SafeHaven is asked, so no check fee is spent), and again when the account is created. Purged accounts don't count.
- **Same phone on the identity record** (e.g. BVN one time, NIN the next): checked once the identity is verified and again when the account is created.
- Both answer `409` with `code: 3004` (`IDENTITY_ALREADY_REGISTERED`) and `details: { reason: 'identity_number' | 'phone', support: { email, subject, body, mailto } }`. The body has the email they signed up with and the masked number; apps open `mailto` from a "Contact support" button.
- Off in development when the BVN bypass is on.

`GET /admin/users/identity-duplicates?kind=personal|business|assistant` (Super Admin, Admin, Compliance Lead; default `personal`) → `{ kind, same_identity_number, same_phone, same_name_and_dob }`. Each is a list of `{ match, count, members: [{ id, email, name, status, created_at }] }`, largest first, at most 100. `match` is the masked number, masked phone, or name and birthday. Same name and birthday can be two people; the first two lists are very likely one.

### Limits on BVN/NIN lookups (sign-up)

Each `POST /auth/register/identity` and `POST /merchant/register/identity` is a SafeHaven lookup we pay for, so they are capped. Defaults (env var to change each):

| Limit | Default | Env |
|---|---|---|
| Wait between lookups, per email | 60 seconds | `IDENTITY_LOOKUP_COOLDOWN_SECONDS` |
| Per email (and per sign-up session) | 3 a day | `IDENTITY_LOOKUPS_PER_EMAIL` |
| Per BVN/NIN, any email | 3 a day | `IDENTITY_LOOKUPS_PER_NUMBER` |
| Per IP address | 20 a day | `IDENTITY_LOOKUPS_PER_IP` |
| Whole platform | 500 a day (UTC), `0` = off | `IDENTITY_LOOKUPS_DAILY_CAP` |
| Wrong identity codes per lookup | 5 | `IDENTITY_OTP_MAX_ATTEMPTS` |

- Refused with `429`, `code: 3005` (`IDENTITY_LOOKUP_LIMIT`), `details: { reason: 'cooldown' | 'email' | 'number' | 'ip' | 'daily_cap' | 'otp_attempts', retry_after_seconds, support: { email, subject, body, mailto } }`. A refused request is not counted. After 5 wrong codes, a new lookup (step 3) is needed.
- A lookup SafeHaven did not charge (its debit failed) is given back.
- Operations are emailed (`IDENTITY_ALERT_EMAILS`, else `MERCHANT_OPS_ALERT_EMAILS`) once at 80% of the daily cap and once when it is reached.
- Counts are in Redis (numbers, emails and IPs hashed). If Redis is down, lookups are allowed but the per-session cap (Mongo) still holds.
- Both endpoints also allow at most 5 requests a minute per IP; the code steps 10.
- Off in development when the BVN bypass is on.


### Admin: Dashboard Summary

Get key summary statistics for the admin dashboard (e.g. total users, transaction volumes).

- **URL**: `/admin/dashboard/summary`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Dashboard summary retrieved",
    "data": {
      "totalUsers": 1500,
      "totalTransactions": 50000,
      "totalVolume": 10000000
    }
  }
  ```

### Admin: Dashboard Analytics

Get monthly analytics data for a specific year.

- **URL**: `/admin/dashboard/analytics`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **Query Params**: `year=2026` (optional)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Dashboard analytics retrieved",
    "data": [
      { "month": "Jan", "users": 100, "volume": 500000 },
      { "month": "Feb", "users": 150, "volume": 750000 }
    ]
  }
  ```

### Admin: Get All Transactions

Get platform-wide transaction history and metrics with filtering and pagination.

- **URL**: `/admin/transactions`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`, `FINANCE_ANALYST`
- **Query Params**: `section` (`bank_transfers` default, `bills`; `payment_requests` and `card_payments` are no longer used by the dashboard), `transfer_type` (`nip` | `book`), `mode`, `bill_type` (bills only: `airtime` | `data` | `cable` | `electricity`), `page`, `limit`, `status`, `from`, `to`, `currency`, `sort`
- **Bills** (`section=bills`): the personal app's bill payments (`type: bill-payment`); each row's `meta` has `bill_type`, `bill_label`, `recipient_name` (provider), `customer_number`, `customer_name`, `product_name`, `bill_cashback_kobo`, `bill_bridgepay_share_kobo`. `metrics.revenueGenerated` is BridgePay's share of SafeHaven's commission on completed bills (bills carry no fee).
- **Business App transactions** are a separate endpoint: `GET /admin/merchants/transactions?direction=in|out&from=&to=&page=&limit=` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE / FINANCE_ANALYST) → `{ transactions: [ { id, organisation: { id, name }, direction, kind (gift | transfer_in | commission | transfer | settlement), counterparty, bank, account_last4, amount_kobo, fee_kobo, revenue_kobo, status, reference, narration, created_at } ], metrics, meta }`, every organisation's payments received and transfers sent, newest first. Volume and revenue count finished rows only (credited gifts, COMPLETED transfers); revenue is BridgePay's part of the fees plus its part of completed link payments (money in only).
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Platform transactions retrieved successfully",
    "data": {
      "transactions": [ ... ],
      "meta": { ... }
    }
  }
  ```

### Admin: Payment Requests (Payment Assistant)

- `GET /admin/payment-requests?status=&user_id=&assigned_assistant_id=&created_by_staff=&page=&limit=` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) → paginated requests; each also has `customer_name`, `service_fee_usd`, `usd_rate_used` and `service_fee_percent`. `created_by_staff=true` lists only requests staff created for a customer (`created_by_admin_id` set); `false` only ones customers created.
- `POST /admin/payment-requests` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE; header `X-Idempotency-Key` required) → creates a request **on behalf of a customer** (e.g. at a support desk). Body: `user_id` plus the same fields as `POST /payment-requests` (`target_amount`, `target_currency`, `website_name`, `website_url`, `is_checkout_session?`, `username?`, `password?`, `comments?`). The request starts `PENDING` with `created_by_admin_id` set, and the customer gets a push/in-app notice (`reference_type: payment_request`) asking them to approve. Nothing is debited until the customer approves it in their app with `POST /payment-requests/:id/fund` (wallet + transaction PIN); they can decline with `DELETE /payment-requests/:id`. 404 if the customer doesn't exist; 400 if their account isn't ACTIVE.
- `POST /admin/payment-requests/:id/confirm` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) → for a staff-created request in `AWAITING_CONFIRMATION`: staff have checked with the customer that the payment went through, so it is marked `COMPLETED` (sets `admin_confirmed_by`) and the assistant's commission is released, as when a customer confirms their own. 400 for requests the customer created (they confirm those). Staff-created requests skip the customer's 30/60-minute confirmation reminders; the 24-hour auto-complete still applies. The customer can still report a problem (`POST /payment-requests/:id/dispute`).
- `GET /admin/payment-requests/:id` (SUPER_ADMIN / ADMIN / CUSTOMER_SERVICE) → the request plus `customer: { id, name, email, phone } | null`, `service_fee_usd` (the fee as charged in USD; worked out from the rate for older USD requests, null for older requests in other currencies), `usd_rate_used` and `service_fee_percent` (fee ÷ NGN amount × 100).
- `GET /admin/payment-requests/metrics` (SUPER_ADMIN / ADMIN / FINANCE_ANALYST / CUSTOMER_SERVICE) → counts and `totalVolumeNgn`, `totalRevenueNgn` (service fees less commissions).
- For CUSTOMER_SERVICE, `commission_kobo` and `totalRevenueNgn` are `null` (BridgePay's revenue is for SUPER_ADMIN / ADMIN / FINANCE_ANALYST). The same applies to `/admin/dashboard/summary` (`total_revenue`, `gross_revenue`, `commissions_paid`), `/admin/transactions` (`metrics.revenueGenerated`, and a bill's commission fields in `meta`), `/admin/merchants/transactions` (`revenue_kobo`, `metrics.revenueGenerated`) and `/admin/pay-links/payments` (`earned_*`, each payment's `bridgepay_kobo` and `revenue_*`).

### Admin: Get Transaction Details

Get complete details of a specific transaction by ID.

- **URL**: `/admin/transactions/:id`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **URL Params**: `:id` (Transaction ObjectId)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Transaction details retrieved successfully",
    "data": {
      "_id": "603d2b...",
      "amount": 500000,
      "type": "bank-transfer",
      "status": "completed",
      "user": { ... }
    }
  }
  ```

### Admin: Get All Users

Get all users with filtering, searching, and pagination.

- **URL**: `/admin/users`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **Query Params**: `page`, `limit`, `status`, `search`, `role`
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Users retrieved successfully",
    "data": {
      "users": [ ... ],
      "meta": { ... }
    }
  }
  ```

### Admin: Get User Details

Get detailed user information, optionally partitioned by sections (e.g. profile, transactions, security).

- **URL**: `/admin/users/:id`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **URL Params**: `:id` (User ObjectId)
- **Query Params**: `section=profile` (optional)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "User details retrieved successfully",
    "data": { ... }
  }
  ```

### Admin: Suspend User

Temporarily suspend a user account, preventing logins and transactions.

- **URL**: `/admin/users/:id/suspend`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **URL Params**: `:id` (User ObjectId)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "User suspended successfully"
  }
  ```

### Admin: Deactivate User

Deactivate a user account (soft delete).

- **URL**: `/admin/users/:id/deactivate`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`
- **URL Params**: `:id` (User ObjectId)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "User deactivated successfully"
  }
  ```

### Admin: Activate User

Re-activate a suspended or deactivated user account. Also cancels a pending user-initiated deletion. Returns `400` if the account has already been purged by `AccountPurgeService` (irreversible).

- **URL**: `/admin/users/:id/activate`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **URL Params**: `:id` (User ObjectId)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "User activated successfully"
  }
  ```

### Admin: Cold Invite

Bootstrap the first admin account using the environment secret.

- **URL**: `/admin/invite/cold`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "firstname": "John",
    "lastname": "Doe",
    "email": "admin@bridgepay.com",
    "role": "SUPER_ADMIN",
    "secret": "your_environment_secret_here"
  }
  ```
  > Roles available: `SUPER_ADMIN`, `ADMIN`, `ACCOUNT_OFFICER`, `CUSTOMER_SERVICE`, `PAYMENT_ASSISTANT`
- **Success Response**:
  ```json
  { "status": "success", "message": "Admin invited successfully", "data": { ... } }
  ```

### Admin: Invite

Invite a new admin account (Must be a Super Admin).

- **URL**: `/admin/invite`
- **Method**: `POST`
- **Auth Required**: Yes (Super Admin JWT)
- **Request Body**:
  ```json
  {
    "firstname": "Jane",
    "lastname": "Smith",
    "email": "jane@bridgepay.com",
    "role": "ADMIN"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Admin invited successfully", "data": { ... } }
  ```

### Admin: Login Check

Check if an admin identity exists.

- **URL**: `/admin/auth/login/check`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "admin@bridgepay.com"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Admin identity verified", "data": { "exists": true } }
  ```

### Admin: Login Authenticate

Verify password and send OTP to the admin email.

- **URL**: `/admin/auth/login/authenticate`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "admin@bridgepay.com",
    "password": "SecurePassword123"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Admin authenticated — Verification code sent" }
  ```

### Admin: Verify OTP

Submit the OTP to complete login and receive an access token.

- **URL**: `/admin/auth/login/otp-verify`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "admin@bridgepay.com",
    "otp": "123456"
  }
  ```
- **Success Response**:
  ```json
  { 
    "status": "success", 
    "message": "Admin Login successful", 
    "data": { 
      "accessToken": "ey...",
      "admin": { ... }
    } 
  }
  ```

### Admin: Forgot Password

Initiate password reset by sending an OTP to the admin's email.

- **URL**: `/admin/password/forgot`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "admin@bridgepay.com"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "If your email is registered, you will receive an OTP" }
  ```

### Admin: Reset Password

Complete the password reset process using the OTP.

- **URL**: `/admin/password/reset`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "admin@bridgepay.com",
    "otp": "123456",
    "password": "NewSecurePassword123"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Password has been reset successfully" }
  ```

### Admin: Change Password

Change the admin password while logged in.

- **URL**: `/admin/password/change`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **Request Body**:
  ```json
  {
    "old_password": "CurrentPassword123",
    "new_password": "NewSecurePassword123"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Password changed successfully" }
  ```



### 3.6 KYC: List Pending

Get all user KYC documents that are awaiting admin review (status is `PENDING`).

- **URL**: `/admin/kyc/pending`
- **Method**: `GET`
- **Auth Required**: Yes (Admin JWT): Super Admin, Admin, Compliance Lead or Customer Support. Support can see where a customer's KYC stands but cannot decide it.
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Pending documents retrieved successfully",
    "data": [
      { 
        "_id": "6a1b...", 
        "user_id": { "_id": "...", "email": "user@example.com" }, 
        "type": "PASSPORT", 
        "status": "PENDING",
        "files": ["url_to_file.jpg"],
        "metadata": {}
      }
    ]
  }
  ```

### 3.7 KYC: Review Document

Approve or Reject a submitted KYC document.

- **URL**: `/admin/kyc/documents/:id/review` (one) or `/admin/kyc/documents/batch-review` (several, with `documentIds`, up to 100)
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT): Super Admin, Admin or Compliance Lead only. Customer Support gets 403.
- **Request Body**:
  ```json
  {
    "status": "REJECTED",
    "reason": "The photo is blurry and the name cannot be read.",
    "next_step": "Upload a clear photo of the front of your ID in good light."
  }
  ```
  > **Note on Status**: The status MUST be exactly `APPROVED` or `REJECTED`. A rejection needs both `reason` (why) and `next_step` (what the customer should do), or it is refused with 400. Both are saved on the document and sent to the customer: "Your NIN document was rejected. Reason: … What to do: …". Approving clears them.
  >
  > Business accounts' documents (KYB for business users) go through the same routes. Organisations use `PATCH /admin/merchants/documents/:documentId/review` with `decision`, `reason` and an optional `next_step` (default: upload a new copy from Settings → Documents); that route and organisation approval are also limited to Super Admin, Admin and Compliance Lead.
- **Success Response**:
  ```json
  { 
    "status": "success", 
    "message": "Document review completed" 
  }
  ```

### 3.8 Tiers: List All

Get all configured KYC tier levels.

- **URL**: `/admin/kyc/tiers`
- **Method**: `GET`
- **Auth Required**: Yes (any staff role: read-only; creating and changing tiers stays with SUPER_ADMIN / ADMIN)
- **Success Response**:
  ```json
  {
    "status": "success",
    "message": "Tiers retrieved successfully",
    "data": [
      {
        "level": 1,
        "name": "Tier 1",
        "description": "Basic verified account",
        "limits": {
          "daily_limit": 5000000,
          "weekly_limit": 0,
          "monthly_limit": 0,
          "max_balance": 30000000,
          "single_limit": 5000000,
          "card_single_limit_usd": 500,
          "card_balance_limit_usd": 500
        },
        "requirements": [{ "label": "BVN or NIN verification", "is_met": true }],
        "is_active": true
      }
    ]
  }
  ```

### 3.9 Tiers: Create

Create a new KYC tier level.

- **URL**: `/admin/kyc/tiers`
- **Method**: `POST`
- **Auth Required**: Yes (Admin JWT)
- **Request Body**:
  ```json
  {
    "level": 2,
    "name": "Tier 2",
    "description": "Enhanced verified account",
    "limits": {
      "daily_limit": 10000000,
      "weekly_limit": 0,
      "monthly_limit": 0,
      "max_balance": 50000000,
      "single_limit": 10000000,
      "card_single_limit_usd": 1000,
      "card_balance_limit_usd": 1000
    },
    "requirements": [
      { "label": "BVN or NIN verification" },
      { "label": "Government-issued ID" },
      { "label": "Utility bill" }
    ]
  }
  ```
  > All monetary limits are in **kobo** (multiply naira × 100).
- **Success Response**:
  ```json
  { "status": "success", "message": "Tier created successfully", "data": { ... } }
  ```

### 3.10 Tiers: Update

Update an existing KYC tier by its level number.

- **URL**: `/admin/kyc/tiers/:level`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **URL Params**: `:level` — integer tier level (e.g. `1`, `2`, `3`, `4`)
- **Limits are not changed here**: a body with `limits` is refused (`400`). Transfer limits are part of the pricing schedule (`POST /admin/pricing`, approved by a second Super Admin). Note the tier records are also rewritten from `tier.defaults.ts` (names, descriptions, requirements) on every server start.
- **Request Body** (any subset of the other tier fields):
  ```json
  {
    "requirements": [
      { "label": "BVN or NIN verification" },
      { "label": "Government-issued ID" }
    ]
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Tier updated successfully", "data": { ... } }
  ```

---

## 💳 4. Payment Requests

All endpoints require `Authorization: Bearer <token>`.

### 4.1 Create Payment Request

Submit a new payment request. Requires an idempotency key header.

- **URL**: `/api/v1/payment-requests`
- **Method**: `POST`
- **Auth Required**: Yes (User JWT)
- **Headers**: `X-Idempotency-Key: <uuid>`
- **Request Body**:
  ```json
  {
    "target_amount": 50,
    "target_currency": "USD",
    "website_name": "Netflix",
    "website_url": "https://netflix.com/checkout",
    "is_checkout_session": false,
    "username": "user@example.com",
    "password": "password123",
    "comments": "Please use the annual plan option"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Payment request created successfully", "data": { "_id": "...", "status": "PENDING", "total_ngn_amount": 88800, ... } }
  ```

### 4.2 Fund Payment Request

Fund a payment request via wallet (immediate) or bank transfer (async).

- **URL**: `/api/v1/payment-requests/:id/fund`
- **Method**: `POST`
- **Auth Required**: Yes (User JWT)
- **Request Body**:
  ```json
  { "funding_method": "WALLET" }
  ```
  or
  ```json
  { "funding_method": "BANK_TRANSFER" }
  ```
- **WALLET Response**: Request transitions to `FUNDED` once SafeHaven completes the transfer to the payment-request account. The user's SafeHaven balance is read first and the total held (guarded); one wallet funding at a time per request. If SafeHaven answers "Pending" the response is `{ "status": "PENDING", "message": "Your payment is being confirmed with the bank…" }` and the money stays held until the status query (every 5 minutes) captures it (→ `FUNDED`) or releases it.
- **WALLET Errors**: `INSUFFICIENT_FUNDS` 5002 when the available balance can't cover the total (amount + service fee + VAT), with `details: { available_kobo, shortfall_kobo, flexible_saved_kobo }`. Savings are never used. `409 IDEMPOTENCY_CONFLICT` while another wallet funding of the same request is running. `502` with no definite answer from SafeHaven (held, never sent twice).
- **Refunds** (assistant rejects, admin cancels a funded request, dispute resolved with refund): a real SafeHaven transfer from the payment-request account back to the user's sub-account (`BPT-REF-…`), once per request; the user's balance then follows SafeHaven. A refund transfer that is refused or unanswered is left `processing` with `meta.needs_review` for operations (nothing is credited on a guess).
- **BANK_TRANSFER Response**: Returns virtual account details; request transitions to `FUNDING_INITIATED` and auto-funds on webhook credit.

### 4.3 List Payment Requests

Get paginated list of all payment requests for the authenticated user.

- **URL**: `/api/v1/payment-requests`
- **Method**: `GET`
- **Auth Required**: Yes (User JWT)
- **Query Params**: `page`, `limit`, `sort`, `status` (optional filter)
- **Success Response**: Paginated list of payment requests. Every request the user sees (here, in `/:id/view` and in other user responses) has `created_by_staff: boolean`: true when BridgePay staff created it for them (`POST /admin/payment-requests`). Such a request starts `PENDING` and the user approves it by funding it (wallet + PIN) or declines by cancelling it; once it is done, staff confirm it with the user (the user can still confirm or report a problem).

### 4.4 Get Payment Request _(deprecated)_

Retrieve a single payment request by ID. **Deprecated** — use `GET /api/v1/payment-requests/:id/view` instead. Returns a `Deprecation: true` response header.

- **URL**: `/api/v1/payment-requests/:id`
- **Method**: `GET`
- **Auth Required**: Yes (User JWT)

### 4.4a Get Payment Request (v2)

Retrieve a single payment request by ID. Replaces the deprecated `GET /:id` endpoint — no HATEOAS links overhead.

- **URL**: `/api/v1/payment-requests/:id/view`
- **Method**: `GET`
- **Auth Required**: Yes (User JWT)
- **Success Response**: Payment request object.

### 4.5 Cancel Payment Request

Cancel a PENDING or FUNDING_INITIATED payment request.

- **URL**: `/api/v1/payment-requests/:id`
- **Method**: `DELETE`
- **Auth Required**: Yes (User JWT)
- **Success Response**: Request transitions to `CANCELLED`.

### 4.6 Confirm Payment Request

Confirm the assistant completed the request. Releases the assistant's commission. Only requests in `AWAITING_CONFIRMATION` can be confirmed.

- **URL**: `/api/v1/payment-requests/:id/confirm`
- **Method**: `POST`
- **Auth Required**: Yes (User JWT)
- **Success Response**:
  ```json
  { "status": "success", "message": "Payment request confirmed successfully", "data": { ... } }
  ```

### 4.7 Dispute Payment Request

Dispute a request the assistant marked as completed. Moves it to `DISPUTED` for admin review. Only requests in `AWAITING_CONFIRMATION` can be disputed.

- **URL**: `/api/v1/payment-requests/:id/dispute`
- **Method**: `POST`
- **Auth Required**: Yes (User JWT)
- **Request Body**:
  ```json
  { "reason": "The item I ordered was not delivered" }
  ```
  `reason` is required, max 500 characters.
- **Success Response**:
  ```json
  { "status": "success", "message": "Dispute submitted successfully", "data": { ... } }
  ```
