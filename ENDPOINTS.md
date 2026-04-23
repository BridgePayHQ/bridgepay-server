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
      "message": "BridgePay API is running",
      "timestamp": "2026-04-20T11:30:00.000Z"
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
        "exists": true
      },
      "_links": {
        "self": { "href": "/auth/login/check", "method": "POST" }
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
        "self": { "href": "/auth/login/authenticate", "method": "POST" }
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
        "user": {
          "id": "ULID",
          "email": "user@example.com",
          "firstname": "John",
          "lastname": "Doe",
          "roles": ["user"]
        }
      },
      "_links": {
        "self": { "href": "/auth/login/otp-verify", "method": "POST" }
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
        "self": { "href": "/auth/register", "method": "POST" }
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
        "sessionToken": "ey..."
      },
      "_links": {
        "self": { "href": "/auth/register/verify-email", "method": "POST" }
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
        "self": { "href": "/auth/register/identity", "method": "POST" }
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
        "self": { "href": "/auth/register/identity/verify", "method": "POST" }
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
        "self": { "href": "/auth/register/identity/preview", "method": "GET" }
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
        "user": {
          "id": "ULID",
          "email": "newuser@example.com",
          "firstname": "John",
          "lastname": "Doe"
        },
        "account": {
          "number": "8027428856",
          "name": "PROVAREX / JOHN DOE",
          "bank": "Safeheaven MFB"
        }
      },
      "_links": {
        "self": { "href": "/auth/register/complete", "method": "POST" }
      }
    }
    ```

---

> [!NOTE]
> In the Swagger documentation, **Registration** and **Login** are now split into separate categories for better clarity.
