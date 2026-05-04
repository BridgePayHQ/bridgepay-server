# BridgePay API Endpoints

This document provides a structured list of all available API endpoints in the BridgePay server.

---

## 🟢 General

### Health Check

Check the status of the API.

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
        "timestamp": "2026-04-20T11:30:00.000Z",
        "_links": {
          "self": { "href": "http://api.bridgepay.com.ng/", "method": "GET" },
          "registration": {
            "href": "http://api.bridgepay.com.ng/api/v1/auth/register",
            "method": "POST",
            "title": "Initiate Registration"
          },
          "login": {
            "href": "http://api.bridgepay.com.ng/api/v1/auth/login/check",
            "method": "POST",
            "title": "Login"
          }
        }
      }
    }
    ```

---

## 🔐 Authentication (Existing Users)

### Step 1: Check Identity

Check if an email or mobile number exists in the database.

- **URL**: `/auth/login/check`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "user@example.com"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Identity check complete",
      "data": {
        "exists": true,
        "_links": {
          "self": { "href": "/api/v1/auth/login/check", "method": "POST" },
          "next": {
            "href": "/api/v1/auth/login/authenticate",
            "method": "POST",
            "title": "Authenticate (Password)"
          }
        }
      }
    }
    ```

### Step 2: Authenticate

Verify password and trigger an OTP send to the registered email.

- **URL**: `/auth/login/authenticate`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "user@example.com",
    "password": "yourpassword"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Account authenticated — Verification code sent to your email",
      "data": null,
      "_links": {
        "self": { "href": "/api/v1/auth/login/authenticate", "method": "POST" },
        "next": {
          "href": "/api/v1/auth/login/otp-verify",
          "method": "POST",
          "title": "Verify OTP"
        }
      }
    }
    ```

### Step 3: Verify OTP

Submit the 6-digit OTP to complete login and receive a JWT.

- **URL**: `/auth/login/otp-verify`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "user@example.com",
    "otp": "123456"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Login successful",
      "data": {
        "accessToken": "ey...",
        "user": { ... },
        "_links": {
          "self": { "href": "/api/v1/auth/login/otp-verify", "method": "POST" },
          "dashboard": { "href": "/api/v1/users/dashboard", "method": "GET", "title": "User Dashboard" }
        }
      }
    }
    ```

---

## 📝 Registration (New Users)

### Step 1: Initiate Registration

Submit an email address to start registration. A 6-digit OTP is sent to that address.

- **URL**: `/auth/register`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "newuser@example.com",
    "referral_code": "REF123"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Registration initiated. OTP sent to your email address.",
      "data": null,
      "_links": {
        "self": { "href": "/api/v1/auth/register", "method": "POST" },
        "next": {
          "href": "/api/v1/auth/register/verify-email",
          "method": "POST",
          "title": "Verify Email OTP"
        }
      }
    }
    ```

### Step 2: Verify Email OTP

Submit the OTP received by email. On success, a `sessionToken` is returned.

- **URL**: `/auth/register/verify-email`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "newuser@example.com",
    "otp": "123456"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Email verified successfully",
      "data": {
        "sessionToken": "ey...",
        "_links": {
          "self": {
            "href": "/api/v1/auth/register/verify-email",
            "method": "POST"
          },
          "next": {
            "href": "/api/v1/auth/register/identity",
            "method": "POST",
            "title": "Submit Identity (BVN/NIN)"
          }
        }
      }
    }
    ```

### Step 3: Submit Identity

Provide identity type (BVN/NIN), the 11-digit number, and date of birth. SafeHaven will send an OTP to the registered phone number.

- **URL**: `/auth/register/identity`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token as Bearer)
- **Request Body**:
  ```json
  {
    "identity_type": "BVN",
    "identity_number": "12345678901",
    "dob": "1990-01-01"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Identity submitted — OTP sent to your registered phone number",
      "data": null,
      "_links": {
        "self": { "href": "/auth/register/identity", "method": "POST" },
        "next": {
          "href": "/auth/register/identity/verify",
          "method": "POST",
          "title": "Verify Identity OTP"
        }
      }
    }
    ```

### Step 4: Verify Identity OTP

Submit the OTP sent to the phone number linked to your BVN/NIN.

- **URL**: `/auth/register/identity/verify`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token as Bearer)
- **Request Body**:
  ```json
  {
    "otp": "123456"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Identity verified successfully",
      "data": null,
      "_links": {
        "self": { "href": "/auth/register/identity/verify", "method": "POST" },
        "next": {
          "href": "/auth/register/identity/preview",
          "method": "GET",
          "title": "Preview Confirmed Identity"
        }
      }
    }
    ```

### Step 5: Preview Identity

Returns the name and date of birth confirmed by SafeHaven for review.

- **URL**: `/auth/register/identity/preview`
- **Method**: `GET`
- **Auth Required**: Yes (Session Token as Bearer)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Identity data retrieved",
      "data": {
        "firstName": "John",
        "middleName": "Quincy",
        "lastName": "Doe",
        "dob": "1990-01-01"
      },
      "_links": {
        "self": {
          "href": "/api/v1/auth/register/identity/preview",
          "method": "GET"
        }
      }
    }
    ```

### Step 6: Complete Registration

Set a password to finalise account creation.

- **URL**: `/auth/register/complete`
- **Method**: `POST`
- **Auth Required**: Yes (Session Token as Bearer)
- **Request Body**:
  ```json
  {
    "password": "newpassword123"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Account created successfully. Welcome to BridgePay!",
      "data": {
        "accessToken": "ey...",
        "user": { ... },
        "account": { ... },
        "_links": {
          "self": { "href": "/api/v1/auth/register/complete", "method": "POST" },
          "dashboard": { "href": "/users/dashboard", "method": "GET", "title": "User Dashboard" }
        }
      }
    }
    ```

---

## 📊 User Dashboard & Profile

### Get Full Profile
Retrieve all personal and account information for the settings page.

- **URL**: `/users/profile`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Request successful",
      "data": {
        "id": "ULID",
        "email": "user@example.com",
        "username": "mralabi",
        "firstname": "Abdulhafeez",
        "middlename": "Opeyemi",
        "lastname": "Alabi",
        "fullname": "ABDULHAFEEZ OPEYEMI ALABI",
        "phone": "+2348063461111",
        "address": { ... },
        "gender": "MALE",
        "employment_status": "EMPLOYED",
        "tier": 1,
        "is_verified": true,
        "kyc_level": "1",
        "created_at": "..."
      }
    }
    ```

### Get Dashboard Data

Retrieve core account metadata and Naira balance.

- **URL**: `/users/dashboard`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Request successful",
      "data": {
        "user": {
          "firstname": "John",
          "lastname": "Doe"
        },
        "naira_balance": 5000.50,
        "usd_equivalent": 3.33,
        "lock_balance": 0,
        "account": {
          "account_number": "0123456789",
          "account_name": "JOHN DOE",
          "bank_name": "SafeHaven",
          "status": "Active",
          "can_debit": true,
          "can_credit": true
        },
        "_links": {
          "self": { "href": "/api/v1/users/dashboard", "method": "GET" },
          "recent-transactions": { "href": "/api/v1/users/recent-transactions", "method": "GET", "title": "Recent Transactions" }
        }
      }
    }
    ```

### Get Recent Transactions

Retrieve exactly the 10 most recent transactions. This endpoint is optimized for the dashboard and does not support pagination or filtering.

- **URL**: `/users/recent-transactions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Request successful",
      "data": [
        {
          "_id": "...",
          "amount": 500000,
          "currency_code": "NGN",
          "type": "bank-transfer",
          "status": "completed",
          "created_at": "2024-04-26T10:00:00Z"
        }
      ],
      "_links": {
        "self": {
          "href": "/api/v1/users/recent-transactions",
          "method": "GET"
        },
        "dashboard": {
          "href": "/api/v1/users/dashboard",
          "method": "GET",
          "title": "User Dashboard"
        },
        "all-transactions": {
          "href": "/api/v1/users/transactions",
          "method": "GET",
          "title": "Full Transaction History"
        }
      }
    }
    ```

### Get All Transactions (Filtered)

Retrieve a paginated list of all transactions with support for various filters.

- **URL**: `/users/transactions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Query Parameters**:
  - `page`: Page number (default: 1)
  - `limit`: Items per page (default: 20)
  - `type`: Filter by transaction type (`bank-transfer`, `book-transfer`, etc.)
  - `from`: Start date (YYYY-MM-DD or ISO string)
  - `to`: End date (YYYY-MM-DD or ISO string)
  - `currency`: Currency code (e.g., `NGN`)
  - `status`: Transaction status (`completed`, `pending`, `failed`)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Request successful",
      "data": {
        "transactions": [ ... ],
        "meta": {
          "totalDocs": 45,
          "limit": 20,
          "totalPages": 3,
          "page": 1,
          "hasNextPage": true,
          "nextPage": 2
        }
      },
      "_links": {
        "self": { "href": "/api/v1/users/transactions", "method": "GET" },
        "recent-transactions": { "href": "/api/v1/users/recent-transactions", "method": "GET", "title": "Recent Transactions" }
      }
    }
    ```

---

## 👤 User Profile & Security

### Set/Update Username

Set a unique username for identifying your account in the system (e.g., for transfers).

- **URL**: `/users/username`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "username": "olatilewa123"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Username updated successfully",
      "data": {
        "id": "ULID",
        "email": "user@example.com",
        "username": "olatilewa123"
      }
    }
    ```

### Set/Update Address
Update your residential address details. This is required for upgrading to KYC Tier 2.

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
    "country": "Nigeria",
    "postal_code": "100001"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Address updated successfully",
      "data": { ... }
    }
    ```

---

## 🛡️ Security Management

### Initiate Password Reset

Request a password reset OTP sent to your registered email.

- **URL**: `/auth/password/forgot`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "user@example.com"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "If your email is registered, you will receive an OTP",
      "data": {
        "_links": {
          "self": { "href": "/auth/password/forgot", "method": "POST" },
          "next": {
            "href": "/auth/password/reset",
            "method": "POST",
            "title": "Complete Password Reset"
          }
        }
      }
    }
    ```

### Complete Password Reset

Reset your password using the OTP received via email.

- **URL**: `/auth/password/reset`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "email": "user@example.com",
    "otp": "123456",
    "password": "newsecurepassword"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Password has been reset successfully",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/auth/password/reset", "method": "POST" },
          "retry": {
            "href": "/api/v1/auth/password/forgot",
            "method": "POST",
            "title": "Resend OTP"
          },
          "login": {
            "href": "/api/v1/auth/login/check",
            "method": "POST",
            "title": "Login"
          }
        }
      }
    }
    ```

### Change Password (Authenticated)

Change your password while logged in by providing the old password.

- **URL**: `/auth/password/change`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "old_password": "currentpassword",
    "new_password": "newsecurepassword"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Password changed successfully",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/auth/password/change", "method": "PATCH" },
          "profile": {
            "href": "/api/v1/users/dashboard",
            "method": "GET",
            "title": "User Dashboard"
          }
        }
      }
    }
    ```

---

## 🔑 Transaction PIN

### Create PIN

Set a 4-digit transaction PIN for securing transfers and other actions.

- **URL**: `/users/pin`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "pin": "1234"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transaction PIN created successfully",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/users/pin", "method": "POST" },
          "dashboard": {
            "href": "/api/v1/users/dashboard",
            "method": "GET",
            "title": "User Dashboard"
          }
        }
      }
    }
    ```

### Change PIN

Update your 4-digit transaction PIN by providing the old one.

- **URL**: `/users/pin/change`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "old_pin": "1234",
    "new_pin": "5678"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transaction PIN updated successfully",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/users/pin/change", "method": "PATCH" },
          "forgot-pin": {
            "href": "/api/v1/users/pin/forgot",
            "method": "POST",
            "title": "Reset Forgotten PIN"
          }
        }
      }
    }
    ```

### Forgot PIN (Initiate Reset)

Request a recovery OTP sent to your registered email for PIN reset.

- **URL**: `/users/pin/forgot`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "A recovery OTP has been sent to your email for PIN reset",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/users/pin/forgot", "method": "POST" },
          "next": {
            "href": "/api/v1/users/pin/reset",
            "method": "POST",
            "title": "Complete PIN Reset"
          }
        }
      }
    }
    ```

### Reset PIN with OTP

Reset your transaction PIN using the recovery OTP received via email.

- **URL**: `/users/pin/reset`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "otp": "123456",
    "new_pin": "9999"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transaction PIN has been reset successfully",
      "data": {
        "_links": {
          "self": { "href": "/api/v1/users/pin/reset", "method": "POST" },
          "retry": {
            "href": "/api/v1/users/pin/forgot",
            "method": "POST",
            "title": "Resend PIN Recovery OTP"
          },
          "dashboard": {
            "href": "/api/v1/users/dashboard",
            "method": "GET",
            "title": "User Dashboard"
          }
        }
      }
    }
    ```

---

## 💸 Transfers (Internal & External)

BridgePay supports both internal wallet-to-wallet transfers and external banking transfers (NIP).

### Step 0: Get Banks

Retrieve a list of supported Nigerian banks for external transfers.

- **URL**: `/transfers/banks`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Banks retrieved successfully",
      "data": [
        { "code": "000013", "name": "Access Bank", "bankCode": "000013" },
        { "code": "000014", "name": "GTBank", "bankCode": "000014" }
      ],
      "_links": {
        "self": { "href": "/api/v1/transfers/banks", "method": "GET" }
      }
    }
    ```

### Step 1: Resolve Recipient

Look up a recipient. For internal transfers, use use email/username. For external transfers, provide a `bank_code`.

- **URL**: `/transfers/resolve`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "identifier": "0123456789",
    "bank_code": "000013"
  }
  ```
  > Omit `bank_code` for internal (BridgePay) transfers.
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Recipient resolved successfully",
      "data": {
        "user_id": null,
        "name": "JOHN DOE",
        "username": null,
        "account_number": "0123456789",
        "bank_name": "External Bank",
        "bank_code": "000013",
        "session_id": "ABC-123-XYZ"
      },
      "_links": {
        "initiate": {
          "href": "/api/v1/transfers/initiate",
          "method": "POST",
          "title": "Initiate Transfer"
        }
      }
    }
    ```
  > For internal (BridgePay) recipients, `session_id` and `bank_code` will be `null`, and `username` will be set (e.g. `"@johndoe"`). The `session_id` returned here must be passed as-is to the initiate step.

### Step 2: Initiate Transfer

Create a pending transfer. For external transfers, include the `bank_code` and `session_id` returned from Step 1.

- **URL**: `/transfers/initiate`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Wait Header Required**: `X-Idempotency-Key` (UUID v4)
- **Request Body**:
  ```json
  {
    "identifier": "0123456789",
    "bank_code": "000013",
    "session_id": "ABC-123-XYZ",
    "amount": 500,
    "remark": "Support"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transfer initiated successfully",
      "data": {
        "user_id": "01KQ2DZ...",
        "amount": 500000,
        "fee": 0,
        "balance": null,
        "currency_code": "NGN",
        "description": "Support",
        "reference": "BPT-01HXYZ...",
        "type": "bank-transfer",
        "mode": "DEBIT",
        "status": "pending",
        "meta": {
          "amount_naira": 500,
          "recipient_account_number": "0123456789",
          "bank_code": "000013",
          "session_id": "ABC-123-XYZ",
          "recipient_name": "External Recipient"
        },
        "idempotency_key": "uuid-v4-...",
        "recipient_id": null,
        "_id": "6626f1c1e4...",
        "created_at": "...",
        "updated_at": "...",
        "_links": {
          "confirm": {
            "href": "/api/v1/transfers/confirm?transaction_id=6626f1c1e4...",
            "method": "POST",
            "title": "Confirm Transfer with PIN"
          }
        }
      }
    }
    ```
  > `balance` is always `null` at this stage — no funds have moved yet. It is populated with the sender's post-debit balance after the confirm step completes.

### Step 3: Confirm Transfer

Finalize the transfer with your transaction PIN.

- **URL**: `/transfers/confirm?transaction_id=6626f1c1e4...`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "pin": "1234"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Transfer completed successfully",
      "data": {
        "_id": "6626f1c1e4...",
        "status": "Completed",
        "balance": 450000
      }
    }
    ```
- **Idempotency**: Re-confirming an already-completed transfer returns the completed transaction (200) without double-debiting.

---

## 🛡️ KYC & Compliance

### Get Account Tiers
Retrieve all available account tiers and their respective limits.

- **URL**: `/kyc/tiers`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Account tiers retrieved successfully",
      "data": [
        {
          "level": 1,
          "name": "Tier 1",
          "limits": { "daily_limit": 50000000, "max_balance": 50000000 }
        },
        ...
      ]
    }
    ```

### Get KYC Status
Retrieve current user's KYC status and history of submitted documents.

- **URL**: `/kyc/status`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "KYC status retrieved successfully",
      "data": {
        "documents": [
           { "type": "ID_CARD", "status": "APPROVED", "verified_at": "..." }
        ]
      }
    }
    ```

### Get Tiers & Limits
Retrieve all available account tiers and their associated limits. Returns the authenticated user's current tier for context.

- **URL**: `/kyc/tiers`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Tiers retrieved successfully",
      "data": {
        "tiers": [
          {
            "level": 1,
            "name": "Tier 1",
            "limits": {
              "daily_limit": 5000000,
              "max_balance": 30000000,
              "card_single_limit_usd": 10000,
              "card_balance_limit_usd": 100000
            },
            "required_documents": ["BVN", "PHONE_NUMBER", "DOB", "HOME_ADDRESS"]
          }
        ],
        "current_tier": 1
      }
    }
    ```

### Submit Document
Submit a document for KYC verification.

- **URL**: `/kyc/documents`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "type": "ID_CARD",
    "document_number": "A12345678",
    "file_url": "https://s3.aws.com/bucket/doc.jpg"
  }
  ```
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Document submitted successfully",
      "data": { ... }
    }
    ```

---

## 🛠️ Admin KYC

### List Pending Documents
Retrieve all documents awaiting admin review.

- **URL**: `/admin/kyc/pending`
- **Method**: `GET`
- **Auth Required**: Yes (JWT + ADMIN Role)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Pending documents retrieved successfully",
      "data": [ ... ]
    }
    ```

### Review Document
Approve or reject a submitted document.

- **URL**: `/admin/kyc/documents/:id/review`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT + ADMIN Role)
- **Request Body**:
  ```json
  {
    "status": "APPROVED",
    "admin_notes": "Valid international passport"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Document review processed successfully",
      "data": { ... }
    }
    ```

---

## 🛠️ Admin Tier Management

### List All Tiers
Retrieve full configurations for all tiers.

- **URL**: `/admin/kyc/tiers`
- **Method**: `GET`
- **Auth Required**: Yes (JWT + ADMIN Role)

### Update Tier
Update the limits or requirements for a specific tier.

- **URL**: `/admin/kyc/tiers/:level`
- **Method**: `PATCH`
- **Auth Required**: Yes (JWT + ADMIN Role)
- **Request Body**:
  ```json
  {
    "limits": {
      "daily_limit": 6000000,
      "max_balance": 40000000
    }
  }
  ```

---

## 🪝 Webhooks

### SafeHaven Webhook
Receive events from SafeHaven regarding account credits, debits, and virtual account transfers. This endpoint is public but protected by provider-specific validation in the service layer.

- **URL**: `/webhooks/safehaven`
- **Method**: `POST`
- **Auth Required**: No (Public)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**: `null`
- **Description**: Handles `account.credit`, `account.debit`, and `virtualAccount.transfer` events. Credits/debits the internal wallet ledger and updates transaction records.

---

---

## 🔔 Notifications

### Get Notification History

Retrieve a paginated list of all notifications for the authenticated user.

- **URL**: `/notifications`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Query Parameters**:
  - `page`: Page number (default: 1)
  - `limit`: Items per page (default: 20)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Notifications retrieved successfully",
      "data": {
        "docs": [
          {
            "_id": "6634a...",
            "receiver_id": "...",
            "activity_type": "transfer_success",
            "title": "Transfer Successful",
            "message": "Your transfer of 5000.00 NGN was successful.",
            "is_read": false,
            "createdAt": "2024-05-03T10:00:00.000Z",
            "metadata": {
              "amount": 5000,
              "currency": "NGN",
              "reference": "BP-..."
            }
          }
        ],
        "totalDocs": 1,
        "limit": 20,
        "totalPages": 1,
        "page": 1,
        "hasNextPage": false,
        "prevPage": null,
        "nextPage": null
      },
      "_links": {
        "self": { "href": "/api/v1/notifications?page=1&limit=20", "method": "GET" }
      }
    }
    ```

### WebSocket: Real-time Notifications

The server emits real-time notifications to connected clients via the `/notifications` namespace.

- **Event Name**: `notification`
- **Room**: `user:{userId}` (Automatically joined upon connection)
- **Payload**:
  ```json
  {
    "id": "6634a...",
    "activity_type": "transfer_success",
    "title": "Transfer Successful",
    "message": "Your transfer of 5000.00 NGN was successful.",
    "createdAt": "2024-05-03T10:00:00.000Z",
    "is_read": false,
    "metadata": {
      "amount": 5000,
      "currency": "NGN",
      "reference": "BP-..."
    }
  }
  ```

---

> [!NOTE]
> In the Swagger documentation, **Registration** and **Login** are now split into separate categories for better clarity. Usernames and PIN management are under the **Users** tag. **Book-to-book transfers** are under the **Transfers** tag.
