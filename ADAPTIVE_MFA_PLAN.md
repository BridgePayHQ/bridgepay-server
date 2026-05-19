# Adaptive MFA & Risk-Based Authentication Architecture

This document maps out the system architecture and flow for implementing **Adaptive MFA / Risk-Based Authentication** inside BridgePay. This pattern balances top-tier fintech security with a frictionless, premium user experience.

---

## 1. Core Objectives
* **Reduce User Friction**: Eliminate repetitive OTP checks for daily users accessing their accounts from trusted devices and home/office networks.
* **Maintain Iron-Clad Security**: Instantly trigger an OTP verification and send security email alerts if a login attempt is made from a new or untrusted location.
* **Reduce Costs**: Save transaction fees on emails and SMS messages by avoiding unnecessary OTP generation on safe logins.

---

## 2. Technical Architecture & Database Design

### Why "IP-Only" Tracking Fails in Production
1. **Dynamic Residential IPs**: Most Internet Service Providers (MTN, Airtel, etc.) rotate public IPs every 24-72 hours. An IP-only tracker will constantly trigger OTP challenges for normal users.
2. **Public Networks (NAT)**: Public places share one public IP. If one user trusts an IP, other malicious users on the same network could inherit that trust.

### The Solution: Combined Subnet & Device Cookie Trust
We combine the user's IP address subnet (e.g. matching `/24` range) with a persistent, signed, cryptographically secure HTTP-Only cookie.

### Database Schema Design
We will introduce a new `DeviceTrust` collection in the database:

```typescript
import { Schema, Document, Types } from 'mongoose';

export interface IDeviceTrust extends Document {
  userId: Types.ObjectId;
  deviceHash: string;      // SHA-256 hash of User-Agent + browser metadata
  trustToken: string;      // Cryptographically signed secure UUID
  ipSubnet: string;        // CIDR subnet block, e.g. "102.89.2.0/24"
  createdAt: Date;
  expiresAt: Date;        // Current date + 7 days
}

export const DeviceTrustSchema = new Schema<IDeviceTrust>({
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  deviceHash: { type: String, required: true },
  trustToken: { type: String, required: true, unique: true },
  ipSubnet: { type: String, required: true },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true },
});

// Set auto-expiration index to automatically prune expired trust records
DeviceTrustSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
```

---

## 3. High-Level Authentication Workflows

### Phase 1: Login Check & Challenge Decision
When a user submits their email and password:

1. **Verify Credentials**: Check the user's password.
2. **Check Browser Cookie**: Look for the incoming `device_trust_token` HTTP-Only cookie.
3. **Compare Trust Metrics**:
   * Has the `device_trust_token` expired?
   * Does the incoming IP match the trusted subnet?
   * Does the User-Agent match the recorded `deviceHash`?
4. **Determine Outcome**:
   * **If Trusted**: Instantly return full JWT Access/Refresh tokens and log the user in immediately. **Bypass the OTP flow entirely.**
   * **If Untrusted / Expired**: Trigger the standard OTP generation, send the security notification/OTP mail, and return a temporary login session.

### Phase 2: MFA Verification & Trust Extension
When the user successfully enters the OTP:

1. **Verify OTP**: Validate the entered code.
2. **Generate Tokens**: Create standard JWT credentials and refresh cookies.
3. **Set/Renew Trust Record**:
   * Generate a fresh, random `trustToken` UUID.
   * Calculate the client's current IP subnet (`ipAddress` masked to its block).
   * Save/Update a `DeviceTrust` record in the database.
4. **Drop Cookie**: Set the HTTP-Only cookie `device_trust_token` with a 7-day expiration.

---

## 4. Logical Flow (Mermaid Diagram)

```mermaid
graph TD
    A[User Submits Email & Password] --> B{Credentials Valid?}
    B -- No --> C[Return Invalid Credentials]
    B -- Yes --> D{Is IP Subnet & Device Trust Cookie Valid?}
    
    D -- Yes [Trusted] --> E[Log in Immediately: Bypass OTP]
    D -- No [Untrusted] --> F[Send Email Alert & Trigger OTP Challenge]
    
    F --> G[User Submits Correct OTP]
    G --> H[Create / Update DeviceTrust Record]
    H --> I[Drop HTTP-Only 7-Day Device Trust Cookie]
    I --> J[Log in Successfully]
```

---

## 5. Security & Verification Strategy
* **HTTP-Only Cookies**: The `device_trust_token` cookie will have the `httpOnly: true`, `secure: true`, and `sameSite: 'lax'` attributes to ensure it cannot be accessed by client-side scripts, protecting it from Cross-Site Scripting (XSS) attacks.
* **Auto-Purge (TTL)**: Mongoose dynamic indexing automatically deletes records from the database the moment `expiresAt` is reached.
* **Subnet Masking**: Instead of exact IP matching, matching the first three octets of an IPv4 address `/24` or the network prefix of IPv6 prevents minor carrier-grade NAT switches from triggering false alerts.
