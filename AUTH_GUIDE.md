# BridgePay Auth Module Guide

This document explains how the Authentication and Registration modules work in `bridgepay-server`, with a focus on the differences between Development and Production environments.

## 🏗️ Architecture
The Auth module is split into three primary services:
- **`AuthService`**: Handles login for existing users.
- **`RegistrationService`**: Manages the multi-step onboarding flow.
- **`OtpService`**: Centralized logic for OTP generation and delivery.

---

## 🛠️ Environment Differences

To speed up development and allow testing without external dependencies, several mocks are active in development mode.

| Feature | Development (`NODE_ENV=development`) | Production (`NODE_ENV=production`) |
| :--- | :--- | :--- |
| **Global Prefix** | `/api` (Endpoints: `/api/v1/...`) | Typically `/api` |
| **Email OTP** | Always `123456` | Cryptographically random 6-digit code |
| **Email Delivery** | **Disabled**. OTP is logged to the terminal. | **Enabled**. Sent via Resend. |
| **SafeHaven Identity** | **Mocked**. Skips real API calls. | **Live**. Hits SafeHaven `/identity/v2`. |
| **Identity OTP** | Always `123456` | Sent via SMS by SafeHaven |

---

## 🚦 Registration Flow

### Step 1: Email Verification
- **Endpoint**: `POST /api/v1/auth/register`
- **Action**: `OtpService` generates a code.
- **Dev Behavior**: OTP is `123456`. No email is sent. Check server logs for:
  `[DEV MODE] Skipping email verification for user@example.com. OTP is 123456`

### Step 2: Verify OTP
- **Endpoint**: `POST /api/v1/auth/register/verify-email`
- **Action**: Validates the code and issues a short-lived `sessionToken`.

### Step 3: Identity Submission
- **Endpoint**: `POST /api/v1/auth/register/identity`
- **Action**: Calls SafeHaven to initiate identity (BVN/NIN) verification.
- **Dev Behavior**: Skips SafeHaven call. Returns a mock `DEV_IDENTITY_ID`.

### Step 4: Verify Identity OTP
- **Endpoint**: `POST /api/v1/auth/register/identity/verify`
- **Action**: Validates the OTP sent to the user's phone (linked to BVN).
- **Dev Behavior**: Enter `123456`. Returns a mock "John Doe" profile.

### Step 5: Complete Registration
- **Endpoint**: `POST /api/v1/auth/register/complete`
- **Action**: Creates the `User`, `Wallet`, and `Account` records.

---

## 🔐 Security Notes
- All registration steps (after email verification) require the `sessionToken` in the `Authorization` header.
- The `AppExceptionFilter` ensures all errors (including provider failures) are returned in a standardized JSON format.
- `HATEOAS` links are provided in responses to guide the frontend through the next steps.
