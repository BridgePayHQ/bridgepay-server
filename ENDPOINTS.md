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

## 📊 User Dashboard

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
        "user": { ... },
        "wallet": { ... },
        "balance": "NGN 5000.00",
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
        "username": "olatilewa123",
        ...
      }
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
        "_id": "6626f1c1e4...",
        "reference": "BPT-01HXYZ...",
        "type": "bank-transfer",
        "status": "Pending",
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

> [!NOTE]
> In the Swagger documentation, **Registration** and **Login** are now split into separate categories for better clarity. Usernames and PIN management are under the **Users** tag. **Book-to-book transfers** are under the **Transfers** tag.
