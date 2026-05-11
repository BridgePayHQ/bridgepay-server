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

## 🔐 Security & Devices

### List Active Sessions

Retrieve a list of all active login sessions and devices.

- **URL**: `/users/security/sessions`
- **Method**: `GET`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Sessions retrieved successfully",
      "data": [
        {
          "id": "UUID",
          "browser": "Arc 1.0",
          "os": "Windows 11",
          "device": "PC",
          "ip_address": "1.2.3.4",
          "location": "Lagos, Nigeria",
          "last_active": "2024-05-09T10:00:00Z",
          "is_current": true
        }
      ]
    }
    ```

### Revoke Session

Terminate a specific login session.

- **URL**: `/users/security/sessions/:sessionId`
- **Method**: `DELETE`
- **Auth Required**: Yes (JWT)
- **Success Response**:
  - **Code**: 204 No Content

---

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

BridgePay supports both internal (book) transfers between BridgePay users and external NIP transfers to any Nigerian bank account. Both types share the same three-step flow and use the sender's own SafeHaven virtual subaccount as the debit source.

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

Look up a recipient before initiating a transfer.

- **Book transfer**: provide an email address or `@username` as `identifier`. Do **not** include `bank_code`.
- **External NIP transfer**: provide an account number as `identifier` and the bank's `bank_code`.

- **URL**: `/transfers/resolve`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body (book transfer)**:
  ```json
  { "identifier": "john@example.com" }
  ```
- **Request Body (external NIP)**:
  ```json
  { "identifier": "0123456789", "bank_code": "000013" }
  ```
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Recipient resolved successfully",
      "data": {
        "user_id": "01KQ...",
        "name": "JOHN DOE",
        "username": "@johndoe",
        "account_number": "5017092659",
        "bank_name": "BridgePay",
        "bank_code": null,
        "session_id": null
      }
    }
    ```
  > For external NIP, `user_id` and `username` are `null`; `bank_code` and `session_id` are populated. The `session_id` must be passed to the initiate step.

### Step 2: Initiate Transfer

Create a pending transfer record. No money moves at this step.

- **URL**: `/transfers/initiate`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Required Header**: `X-Idempotency-Key: <uuid-v4>`
- **Request Body (book transfer)**:
  ```json
  {
    "identifier": "john@example.com",
    "amount": 500,
    "remark": "Support"
  }
  ```
- **Request Body (external NIP)**:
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
        "_id": "6626f1c1e4...",
        "reference": "BPT-DR-01HXYZ...",
        "type": "book-transfer",
        "mode": "DEBIT",
        "status": "pending",
        "amount": 50000,
        "balance": null,
        "meta": {
          "amount_naira": 500,
          "recipient_name": "JOHN DOE",
          "recipient_username": "@johndoe",
          "recipient_account_number": "5017092659"
        },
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
  > `balance` is always `null` at this stage. It is populated with the sender's post-debit balance after confirm completes.

### Step 3: Confirm Transfer

Execute the transfer with the transaction PIN.

- **URL**: `/transfers/confirm?transaction_id=6626f1c1e4...`
- **Method**: `POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  { "pin": "1234" }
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
        "status": "completed",
        "balance": 450000
      }
    }
    ```
- **Idempotency**: Re-confirming an already-completed transfer returns the completed record without double-debiting.

---

## 🛡️ KYC & Compliance

### Get Tiers & Requirement Progress

Retrieve all available account tiers, their respective limits, and the requirements needed to reach them. This endpoint calculates real-time progress (`is_met`) for each requirement based on the authenticated user's profile data and submitted documents.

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
            "level": 0,
            "name": "Tier 0",
            "description": "Basic account after registration",
            "is_active": true,
            "limits": {
              "maximum_account_limit": "₦500,000",
              "maximum_transaction_limit": "₦50,000",
              "card_limit_per_transaction": "$0",
              "card_balance_limit": "$0"
            },
            "requirements": [
              { "label": "Basic Registration", "is_met": true }
            ]
          },
          {
            "level": 1,
            "name": "Tier 1",
            "description": "Identity verified",
            "is_active": true,
            "limits": {
              "maximum_account_limit": "₦3,000,000",
              "maximum_transaction_limit": "₦500,000",
              "card_limit_per_transaction": "$0",
              "card_balance_limit": "$0"
            },
            "requirements": [
              { "label": "BVN or NIN", "is_met": true },
              { "label": "Phone Number", "is_met": true },
              { "label": "Date of Birth", "is_met": true },
              { "label": "Home Address", "is_met": false }
            ]
          },
          {
            "level": 2,
            "name": "Tier 2",
            "description": "Full identification",
            "is_active": false,
            "limits": {
              "maximum_account_limit": "₦10,000,000",
              "maximum_transaction_limit": "₦1,000,000",
              "card_limit_per_transaction": "$5,000",
              "card_balance_limit": "$10,000"
            },
            "requirements": [
              { "label": "BVN and NIN", "is_met": false },
              { "label": "Upload ID (Passport, NIN, Voter's Card, or License)", "is_met": false },
              { "label": "Photo", "is_met": false },
              { "label": "Proof of Address", "is_met": false }
            ]
          }
        ],
        "current_tier": 1
      }
    }
    ```
  > `is_active` for a tier is only `true` if **all** requirements for that tier (and previous tiers) are met. `is_met` is calculated dynamically against user profile fields and approved document records.

### Get KYC Document Status

Retrieve the current status of all submitted KYC documents.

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
           {
             "type": "PASSPORT",
             "document_number": "A12345678",
             "status": "APPROVED",
             "files": [
               {
                 "url": "https://...",
                 "key": "uploads/passport-front.jpg",
                 "size": 123456,
                 "original_name": "passport-front.jpg",
                 "mime_type": "image/jpeg"
               }
             ],
             "verified_at": "...",
             "verified_by": "..."
           }
        ]
      }
    }
    ```

### Submit Document
Submit a document for KYC verification. This endpoint supports multiple files for a single document type (e.g., front and back of an ID card).

- **URL**: `/kyc/documents`
- **Method**: `/POST`
- **Auth Required**: Yes (JWT)
- **Request Body**:
  ```json
  {
    "type": "PASSPORT",
    "document_number": "A12345678",
    "files": [
      {
        "url": "https://bridgepay-live.s3.amazonaws.com/uploads/passport-front.jpg",
        "key": "uploads/passport-front.jpg",
        "size": 123456,
        "original_name": "passport-front.jpg",
        "mime_type": "image/jpeg"
      },
      {
        "url": "https://bridgepay-live.s3.amazonaws.com/uploads/passport-back.jpg",
        "key": "uploads/passport-back.jpg",
        "size": 123456,
        "original_name": "passport-back.jpg",
        "mime_type": "image/jpeg"
      }
    ]
  }
  ```
  > `files` should be an array of objects returned by the `/storage/upload` endpoint.
  
- **Valid Types**:
  - `BVN`, `NIN`, `DRIVERS_LICENSE`, `PASSPORT`, `VOTERS_CARD` (Identity)
  - `UTILITY_BILL` (Address Proof)
  - `CAC_CERTIFICATE`, `MEMORANDUM_AND_ARTICLES`, `DIRECTORS_ID` (Business)

- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Document submitted successfully",
      "data": {
        "_id": "...",
        "type": "PASSPORT",
        "status": "PENDING",
        "files": [ ... ]
      }
    }
    ```

---

## 🔑 Admin Authentication

### Step 1: Check Admin Identity

Verify if an administrative account exists for the given identity.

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
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "Admin identity verified",
      "data": {
        "exists": true
      }
    }
    ```

### Step 2: Admin Password Authentication

Validate admin password and trigger administrative OTP.

- **URL**: `/admin/auth/login/authenticate`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**:
  ```json
  {
    "identity": "admin@bridgepay.com",
    "password": "secureadminpass"
  }
  ```
- **Success Response**:
  - **Code**: 200 OK

### Step 3: Admin OTP Verification

Submit administrative OTP to receive session token.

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
  - **Code**: 200 OK
  - **Content**:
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

---

## 👥 Admin Management

### Cold Invite Admin

Bypass internal auth using a secret key to seed the first admins.

- **URL**: `/admin/invite/cold`
- **Method**: `POST`
- **Auth Required**: No (Requires `INVITE_SECRET` in body)
- **Request Body**:
  ```json
  {
    "email": "superadmin@bridgepay.com",
    "secret": "your-cold-invite-secret"
  }
  ```

### Invite Admin

Create a new admin account via an existing administrative session.

- **URL**: `/admin/invite`
- **Method**: `POST`
- **Auth Required**: Yes (SUPER_ADMIN or ADMIN Role)
- **Request Body**:
  ```json
  {
    "email": "newadmin@bridgepay.com",
    "role": "ADMIN"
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
    "reason": "Valid international passport"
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

### Create Tier

Create a new account tier with specified limits and requirements.

- **URL**: `/admin/kyc/tiers`
- **Method**: `POST`
- **Auth Required**: Yes (ADMIN Role)
- **Request Body**:
  ```json
  {
    "level": 4,
    "name": "Elite",
    "limits": {
      "daily_limit": 100000000,
      "max_balance": 100000000
    }
  }
  ```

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

## 📁 Storage & File Uploads

### Upload File
Upload a file (image or document) directly to AWS S3. Images are automatically optimized (resized and compressed) before storage.

- **URL**: `/storage/upload`
- **Method**: `POST`
- **Auth Required**: No
- **Request Body**: `multipart/form-data`
  - `file`: The binary file to upload.
- **Success Response**:
  - **Code**: 201 Created
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "File uploaded successfully",
      "data": {
        "url": "https://bridgepay-live.s3.amazonaws.com/uploads/uuid.jpg",
        "key": "uploads/uuid.jpg",
        "size": 123456,
        "original_name": "passport.jpg",
        "mime_type": "image/jpeg"
      }
    }
    ```

### Get File URL
Generate a fresh pre-signed URL for an existing S3 object by key. Useful for accessing protected files or refreshing expired URLs.

- **URL**: `/storage/file-url`
- **Method**: `GET`
- **Auth Required**: No
- **Query Parameters**:
  - `key`: The S3 object key (e.g., `uploads/uuid.jpg`)
- **Success Response**:
  - **Code**: 200 OK
  - **Content**:
    ```json
    {
      "status": "success",
      "message": "File URL generated successfully",
      "data": {
        "url": "https://bridgepay-live.s3.amazonaws.com/uploads/uuid.jpg?X-Amz-...",
        "key": "uploads/uuid.jpg"
      }
    }
    ```

---

---

> [!NOTE]
> In the Swagger documentation, **Registration** and **Login** are now split into separate categories for better clarity. Usernames and PIN management are under the **Users** tag. **Book-to-book transfers** are under the **Transfers** tag.
