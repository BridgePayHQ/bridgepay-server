# BridgePay API Documentation

This document provides a comprehensive and structured list of all available API endpoints in the BridgePay server.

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

Provide account type and BVN/NIN. Triggers SafeHaven OTP to the phone linked to the identity.

- **URL**: `/auth/register/identity`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token)
- **Request Body**:
  ```json
  {
    "account_type": "PERSONAL",
    "identity_type": "BVN",
    "identity_number": "12345678901",
    "dob": "1990-01-01"
  }
  ```
  | Field | Type | Values | Required |
  |---|---|---|---|
  | `account_type` | string | `PERSONAL`, `BUSINESS` | Yes |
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
      "account": { "account_number": "0123456789", "bank_name": "SafeHaven" }
    }
  }
  ```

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
- **Request Body**:
  ```json
  {
    "street": "9, Gafaru Banire street",
    "city": "Egbeda",
    "lga": "Alimosho",
    "state": "Lagos",
    "country": "Nigeria"
  }
  ```
- **Success Response**:
  ```json
  { "status": "success", "message": "Address updated successfully" }
  ```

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
- **Query Params**: `page`, `limit`, `type`, `status`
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
- **Query Params**: `type`, `status`, `startDate`, `endDate`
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
    "data": { "account_name": "JOHN DOE", "account_number": "0123456789" }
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

Set transaction PIN.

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

> **SafeHaven webhooks for organisations are not trusted on their own.** SafeHaven documents no webhook signature, so a webhook is only a nudge. A credit to an organisation's sub-account is booked only once it appears on that sub-account's SafeHaven statement (`GET /accounts/:id/statement`, matched by session id, payment reference, transaction id or narration part), for the statement's amount; until then it is a pending credit that is looked for again on a back-off for 24 hours, then left `unconfirmed` (nothing credited) for operations. A transfer webhook is settled from SafeHaven's status query (`POST /transfers/tqs`) using the session id SafeHaven returned when the transfer was sent: NIP `00` completes it, an explicit Failed/Reversed refunds it, anything else leaves it open. Consumer wallet credits are handled outside this module and still trust the payload.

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
- **Turn off** `POST /merchant/auth/biometric/disable` (no auth), body `{ "credential_id" }` — used by "Switch account".

### Merchant: Delete Account

Settings → Delete account (App Store 5.1.1(v), Google Play).

- **Staff member** (any role but owner): `POST /merchant/account/delete` `{ "password", "reason"? }` → `{ "outcome": "deleted", "deletion_scheduled_for" }`. Their login is switched off at once (signed out everywhere, fingerprint sign-in and pushes off) and the owner is told. Operations can restore it until `deletion_scheduled_for` (`ACCOUNT_DELETION_GRACE_DAYS`, 30 by default); then the email is released for a new sign-up (the original kept in `archived_email`). Name, phone, BVN/NIN and date of birth are **kept for the AML record-keeping period** (`MERCHANT_RECORD_RETENTION_DAYS`, never under 1,826 days / 5 years) for the CBN, NFIU and law enforcement, then anonymised. Payments, transfers and the ledger are never deleted.
- **Owner**: the same call asks BridgePay to close the organisation → `{ "outcome": "closure_requested", "closure_requested_at" }`. Refused (409) while any pocket holds money, a transfer is in progress or a received payment is still being confirmed. The organisation works as normal until operations confirm (`POST /admin/merchants/:id/closure/confirm`: DEACTIVATED, every login closed as above) or decline (`POST /admin/merchants/:id/closure/decline` `{ "reason" }`, shown to the organisation). `DELETE /merchant/account/closure` cancels the request. Requests appear in the operations alerts.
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

### Merchant: Staff

The owner manages the team; everyone else gets `403` / `1004`. The team is listed on `GET /merchant/settings` as `staff`, each `{ "id", "name", "email", "role", "status": "active" | "invited", "is_me" }`. Assignable roles are `admin`, `treasurer` and `approver`; nobody can change or remove themselves or an owner (`403`).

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
- **Success Response**: `data` is CSV text (Date, Reference, Purpose, Donor, Donor email, Amount, Fee, Net). Donor emails only where consent was given (MER-31).

How gifts get in: a completed SafeHaven credit to an organisation's account is recorded by the webhook (`handleCreditWebhook`) into General, or into the purpose named by a `BPP:<purposeId>` tag in the transfer narration. Fee = the transfer pricing sheet (`transfer-pricing.ts`), paid by the organisation: a gift from the BridgePay app is BridgePay-to-BridgePay (free up to ₦1,000, then ₦5); a bank transfer is interbank by the organisation's tier that week, counting its bank-transfer gifts since Monday (Tier 1: ₦10 bank fee + ₦0.75 VAT + ₦5 = ₦15.75). Never more than the gift. Each gift keeps `fee_breakdown`; the purpose is credited the net amount.

### Merchant Withdrawals: Overview

- **URL**: `/merchant/withdrawals/overview`
- **Method**: `GET`
- **Success Response**:
  ```json
  { "data": { "settlement_account": { "bank_name", "account_name", "account_last4", "verified" }, "can_withdraw": false, "blocked_reason": "Withdrawals unlock once BridgePay has approved your organisation.", "transfers": { "can_transfer": true, "blocked_reason": null, "limits": { "single_limit_kobo": 50000000, "daily_limit_kobo": 50000000, "used_today_kobo": 0, "daily_remaining_kobo": 50000000 } }, "purposes": [ { "id", "name", "icon", "color", "available_kobo" } ], "recent": [ { "id", "kind": "settlement" | "transfer", "beneficiary": { "bank_name", "account_name", "account_last4" }, "purpose", "amount_kobo", "fee_kobo", "status", "reference", "created_at" } ] } }
  ```
  `transfers` says whether the organisation can send to other accounts right now, and the day's limits. `recent` mixes settlement withdrawals and transfers, newest first.

### Merchant Withdrawals: Quote

Prices a payout (business-tier transfer fee) and re-confirms the settlement account by SafeHaven name enquiry (MER-18/19). Needs the organisation `ACTIVE` with a verified settlement account. Minimum ₦100.

- **Roles**: quote and create require the staff member to be an `owner`, `admin` or `treasurer`; an `approver` gets `403` / `1004`. Purpose create/rename/delete require `owner` or `admin`.
- **URL**: `/merchant/withdrawals/quote`
- **Method**: `POST`
- **Request Body**: `{ "purpose_id": "...", "amount_kobo": 5000000 }`
- **Success Response**: `{ "data": { "quote_id", "purpose", "amount_kobo", "fee_kobo", "total_debit_kobo", "beneficiary": { "bank_name", "account_name", "account_last4", "verified": true }, "expires_at" } }` (valid 10 minutes)

### Merchant Withdrawals: Create

Confirms a quote with the staff member's passcode (5 wrong attempts clear it), debits the purpose atomically and sends the SafeHaven transfer with `paymentReference = BPW-…`. A `Completed` response finalises it; `Pending` is finished by the outward-transfer webhook; failures refund the purpose. A failure means the bank answered and refused, or the request never left. If the transfer request got **no definite answer** (a timeout, a dropped connection, a 5xx, or "Duplicate transaction" on the client's automatic retry) the bank may have paid it, so nothing is refunded: the payout becomes `needs_review` with the money held, the caller gets `502`, and a late webhook or operations settles it. The same rule applies to a donor's gift (`POST /giving`), which stays `processing` for the recovery job.

- **URL**: `/merchant/withdrawals`
- **Method**: `POST`
- **Headers**: `X-Idempotency-Key` (required, 8–128 chars) — the same key returns the original withdrawal (BKD-03).
- **Request Body**: `{ "quote_id": "...", "pin": "1234" }`
- **Success Response**: `{ "data": { "id", "kind": "settlement", "beneficiary", "purpose", "amount_kobo", "fee_kobo", "status": "processing" | "completed", "reference": "BPW-…", "created_at" } }`
- A quote made by `/merchant/transfers/quote` is refused here with `404`.

### Merchant Transfers

Every organisation type (business and non-profit) can send money from a purpose to any other bank account or BridgePay account. A transfer is stored as a withdrawal with `kind: "transfer"`, so it shares the withdrawal's idempotency, record-first debit, refund-on-confirmed-failure, status recovery and operations review. Every endpoint needs an `owner`, `admin` or `treasurer`, an `ACTIVE` organisation and a provisioned collection account; otherwise `403` / `1004` (a settlement withdrawal that is blocked keeps answering `401` / `1004`).

**Limits**: follow the organisation's KYC level at SafeHaven (from name enquiry on its own account, re-read daily; stored as `safehaven_kyc_level`): level 1, 2 or 3 uses the Business Level 1, 2 or 3 tier's `single_limit` and `daily_limit` (kobo, editable in the tiers collection; `0` means no cap). An unknown level uses Level 1. The limits object also returns `kyc_level` and `tier_name`. The day is the Africa/Lagos calendar day and counts every transfer that was not failed or reversed. Over the limit returns `400` / `6003`. Settlement withdrawals are not counted.

- **Banks** — `GET /merchant/transfers/banks`
  `{ "data": [ { "code": "999240", "name": "BridgePay (Safe Haven MFB)", "is_bridgepay": true, "logo_url": null }, { "code": "000013", "name": "GTBank", "is_bridgepay": false, "logo_url": "/public/bank-logos/guaranty-trust-bank.png" } ] }`
  BridgePay first, then the banks by name. Pick the BridgePay entry to pay a BridgePay user or organisation by account number. `logo_url` is a path on this server, e.g. `/public/bank-logos/zenith-bank.png` (prefix it with the server origin, not `/api/v1`), or `null` when no logo is known and always for BridgePay, which the app draws itself. BridgePay hosts the logos: `scripts/fetch-bank-logos.js` copies them from nigerianbanks.xyz into `public/bank-logos/` (shrunk to 128px) and writes `src/app/merchants/bank-logos.manifest.ts`; nothing is fetched at run time.
- **Resolve** — `POST /merchant/transfers/resolve` (30 a minute)
  Body `{ "bank_code": "000013", "account_number": "0123456789" }`. Runs a name enquiry and returns `{ "bank_code", "bank_name", "account_number", "account_name" }`. `400` / `2001` when the bank is not in the list, the account cannot be confirmed, or it is the organisation's own collection account.
- **Quote** — `POST /merchant/transfers/quote` (20 a minute)
  Body `{ "purpose_id": "...", "amount_kobo": 5000000, "bank_code": "000013", "account_number": "0123456789", "narration": "Invoice 204" }`. `narration` is optional, 60 characters at most. The name enquiry runs again here; an account name sent by the client is ignored. Minimum ₦100. Response as the withdrawal quote plus `"kind": "transfer"`, `"narration"` and `"fee_breakdown": { "tier": "tier_1" | "tier_2" | "tier_3" | null, "internal", "bank_fee_kobo", "vat_kobo", "bridgepay_fee_kobo", "total_kobo" }`. Valid 10 minutes.
  Fees follow the pricing sheet (`src/app/merchants/transfer-pricing.ts`). To the BridgePay entry: free up to ₦1,000, then ₦5. To any other bank: bank partner fee + 7.5% VAT on it + BridgePay fee, by the organisation's tier (transfers sent since Monday, Lagos time, counting this one: Tier 1 up to 100,000, Tier 2 up to 500,000, Tier 3 above). Tier 1 up to ₦1M is ₦10 + ₦0.75 + ₦5 = ₦15.75. Transfer list items carry the same `fee_breakdown` (`null` on older transfers).
- **Create** — `POST /merchant/transfers` (10 a minute)
  Header `X-Idempotency-Key`; body `{ "quote_id": "...", "pin": "1234" }`. Same response as creating a withdrawal, with `"kind": "transfer"`. A quote made by `/merchant/withdrawals/quote` is refused with `404`. The recipient's statement reads `<organisation name>: <narration>`, or `Transfer from <organisation name>` without a note.

### Admin: Bank Logos

- **URL**: `/admin/banks/logos` (`GET`, admin roles)
- **Success Response**: `{ "data": { "by_code": { "000013": "/public/bank-logos/guaranty-trust-bank.png", ... }, "by_name": { "guaranty trust": "/public/bank-logos/guaranty-trust-bank.png", "gtbank": "...", ... } } }`
- The logo index the transfer bank lists use (`src/app/merchants/bank-logos.ts`), for screens that only know a bank's code or name. Look up by NIP code first, then by the name normalised as `normaliseBankName` does (lower case, `&` → `and`, punctuation removed, the words plc, limited, ltd, nigeria, nig, of, the, bank, banks, mfb, microfinance, company, co dropped). Paths are on this server: prefix them with the server origin, not `/api/v1`. No SafeHaven call.

### Admin: Merchants

- **URL**: `/admin/merchants?status=&search=&page=&limit=` (`GET`), `/admin/merchants/:id` (`GET`), `/admin/merchants/overview?month=YYYY-MM` (`GET`)
- **Overview response** (admin dashboard "Giving" section; amounts in kobo, month defaults to the current Africa/Lagos month):
  ```json
  { "data": { "month": "2026-09", "organisations": { "total", "pending_approval", "active", "suspended", "deactivated" }, "gifts_this_month": { "count", "amount_kobo", "fee_kobo", "net_kobo" }, "gifts_all_time": { "count", "amount_kobo", "fee_kobo", "net_kobo" }, "payouts_this_month": { "count", "amount_kobo", "fee_kobo", "pending_count" }, "top_organisations": [ { "id", "name", "type", "donation_count", "raised_kobo" } ] } }
  ```
  `fee_kobo` on gifts is BridgePay's organisation-paid giving fee; `top_organisations` ranks by net raised, 5 at most. `needs_review: { withdrawals, donations }` counts money-movement records a person must settle.

### Admin Merchants: Fee Sweep

BridgePay's fees stay in each organisation's SafeHaven sub-account until swept to `SAFEHAVEN_REVENUE_ACCOUNT`, daily at 02:00 Lagos time, only when `MERCHANT_FEE_SWEEP_ENABLED="true"`. A sweep takes the smaller of (a) fees earned (gift fees on credited gifts + BridgePay's part of completed transfer fees, `fee_breakdown.bridgepay_fee_kobo`) less earlier sweeps, and (b) SafeHaven's balance less purpose balances less transfers still in flight; nothing under ₦1,000; skipped while a sweep is open or money is moving between pockets. Recorded (`BPS-…`) before the transfer; a definite refusal fails it, no answer holds it for review (counted as swept).

- **URL**: `/admin/merchants/:id/fee-sweep` (`POST`) — run one organisation's sweep now. Returns `{ "swept": false, "reason" }` or `{ "swept": true, "amount_kobo", "status", "reference" }`.
- **Operations alerts**: emails `MERCHANT_OPS_ALERT_EMAILS` (links to `ADMIN_APP_URL/organisations/:id`) about transfers and fee sweeps in review, credits SafeHaven never confirmed, gifts in review and organisations waiting for approval: each new item within 15 minutes (once), and everything still open at 08:00 Lagos. `POST /admin/merchants/ops-alerts/summary` sends that summary now → `{ "open": <count> }`. Without addresses, or in development/staging, the email is only logged.
- **Registration documents**: `GET /admin/merchants/:id/documents` → the organisation's list as above plus `history` (every upload, with `uploaded_by`, `reviewed_by`). `GET /admin/merchants/documents/:documentId/file` streams the file (`Content-Disposition: inline`). `PATCH /admin/merchants/documents/:documentId/review` `{ "decision": "approve" | "reject", "reason" }` (reason required to reject, shown to the organisation); only a document `in_review`; the organisation is notified. New uploads appear in the operations alerts ("Documents to check").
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

### Merchant Notifications

The bell on Home. Organisation-wide notices (gift received, withdrawal completed/failed, organisation approved) plus personal ones (new-device sign-in). Generated by the ledger services; never block the action they describe.

- **URL**: `/merchant/notifications?page=&limit=` (`GET`), `/merchant/notifications/:id/read` (`PATCH`), `/merchant/notifications/read-all` (`PATCH`), `/merchant/notifications/clear` (`POST`, body `{ "ids"?: ["..."] }` up to 100; omit `ids` to clear everything you can see; returns `{ "cleared" }`). Clearing hides a notice for the staff member who cleared it only; an organisation-wide notice stays for the others, and cleared notices no longer count as unread. Listed notices carry `bank`: for a transfer notice (`reference_type: "withdrawal"`) the bank paid as `{ "name", "code", "logo_url" }` (`logo_url` a path on this server or null), otherwise `null`
- **Auth Required**: Yes (merchant access token)
- **Success Response** (list): paginated
  ```json
  { "data": { "docs": [ { "id", "type": "donation" | "withdrawal" | "account" | "security" | "system", "title", "message", "reference_type": "donation" | "withdrawal" | null, "reference_id", "read_at": null, "created_at" } ], "totalDocs", "page", "hasNextPage", "nextPage" } }
  ```
  `GET /merchant/dashboard` → `unread_notifications` is the unread count of the same set.

## 💝 Giving (consumers → organisations)

Consumer-app endpoints for giving to a merchant organisation. A gift is a SafeHaven
book transfer from the donor's sub-account to the organisation's, recorded as a
`BOOK_TRANSFER` DEBIT transaction for the donor and a donation for the organisation.
The donor pays no fee (the platform fee is organisation-paid, SRD §11). Amounts are kobo.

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

- **URL**: `/giving/organisations?search=&page=&limit=`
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

Confirmed with the donor's transaction PIN and subject to their KYC-tier single/daily limits. Minimum ₦100.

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
- **Success Response**:
  ```json
  {
    "status": "success", "message": "Gift sent",
    "data": { "id", "reference": "BPD-…", "donation_reference": "BPD-…", "organisation": { "id", "name" }, "purpose": { "id", "name" }, "amount_kobo": 500000, "anonymous": false, "status": "completed", "created_at" }
  }
  ```
- **Errors**: `401` wrong PIN · `400` insufficient balance / over tier limit · `502` bank transfer failed (balance restored) · `404` organisation not approved or purpose not found.

## 🟡 Referral & Commission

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
- **Roles Required**: `SUPER_ADMIN`, `ADMIN`, `CUSTOMER_SERVICE`
- **Query Params**: `page`, `limit`, `type`, `status`, `startDate`, `endDate`, `search`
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
- **Auth Required**: Yes (Admin JWT)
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

- **URL**: `/admin/kyc/documents/:id/review`
- **Method**: `PATCH`
- **Auth Required**: Yes (Admin JWT)
- **Request Body**:
  ```json
  { 
    "status": "APPROVED", 
    "reason": "All documents are clear and valid" 
  }
  ```
  > **Note on Status**: The status MUST be exactly `APPROVED` or `REJECTED`. If you reject a document, you should provide a `reason` so the user knows what to fix.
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
- **Auth Required**: Yes (Admin JWT)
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
- **Request Body** (any subset of tier fields):
  ```json
  {
    "limits": {
      "daily_limit": 15000000,
      "single_limit": 15000000
    },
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
- **WALLET Response**: Request transitions to `FUNDED`.
- **BANK_TRANSFER Response**: Returns virtual account details; request transitions to `FUNDING_INITIATED` and auto-funds on webhook credit.

### 4.3 List Payment Requests

Get paginated list of all payment requests for the authenticated user.

- **URL**: `/api/v1/payment-requests`
- **Method**: `GET`
- **Auth Required**: Yes (User JWT)
- **Query Params**: `page`, `limit`, `sort`, `status` (optional filter)
- **Success Response**: Paginated list of payment requests.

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
