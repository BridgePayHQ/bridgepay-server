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
    "data": [{ "bank_name": "Safe Haven MFB", "bank_code": "000013" }]
  }
  ```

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

### 2.32 Security: Deactivate Account

Soft delete/deactivate the user's account and log them out.

- **URL**: `/users/deactivate`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Your account has been deactivated successfully",
      "data": null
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

Re-activate a suspended or deactivated user account.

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