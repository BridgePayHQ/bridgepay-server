# BridgePay API — Security Findings & Remediation Plan

> **Scope:** Full static review of `bridgepay-server/src/` for vulnerabilities likely to be discovered during API penetration testing.
> **Date:** 2026-05-15 | **Last Updated:** 2026-05-15
> **Classification:** Internal — do not share outside engineering team

---

## Severity Legend

| Severity | Definition |
|----------|------------|
| **CRITICAL** | Directly exploitable; enables account takeover, financial fraud, or privilege escalation with no pre-conditions |
| **HIGH** | Requires low effort to exploit; significant data exposure or service disruption possible |
| **MEDIUM** | Exploitable with moderate effort or in combination with another issue |
| **LOW** | Defence-in-depth gap; low direct impact but weakens the overall posture |

---

## Summary Table

| # | Severity | Status | Category | Title | File(s) |
|---|----------|--------|----------|-------|---------|
| 1 | CRITICAL | ✅ Fixed | Rate Limiting | No rate limiting on any endpoint | All controllers |
| 2 | CRITICAL | ✅ Fixed | Cryptography | `Math.random()` used for OTP generation | `auth/services/otp.service.ts` |
| 3 | CRITICAL | ✅ Fixed | Auth | OTP not invalidated after failed attempts | `auth/services/auth.service.ts` |
| 4 | CRITICAL | ✅ Fixed | Auth | Admin cold-invite: no rate limit, plaintext secret comparison | `admin/controllers/admin.controller.ts` |
| 5 | CRITICAL | ⏸ Deferred | Webhooks | Webhook signature validation skipped if env var is missing | `webhooks/safehaven-webhook.controller.ts:55` |
| 6 | CRITICAL | ✅ Fixed | Secrets | Weak temp admin password (`Math.random()`) sent in plaintext email | `admin/services/admin.service.ts` |
| 7 | HIGH | ⚠️ Mitigated | Auth | User enumeration on identity-check endpoints — intentional UX, rate-limited | `auth/controllers/auth.controller.ts:55` |
| 8 | HIGH | ⏸ Deferred | Auth | Swagger UI exposed in production (to be removed entirely — Apidog used instead) | `main.ts:156` |
| 9 | HIGH | ✅ Fixed | Auth | JWT secret not validated for existence or strength at startup | `app.module.ts` |
| 10 | HIGH | ✅ Fixed | Auth | No JWT algorithm pinned — algorithm confusion possible | `app.module.ts`, `jwt-auth.guard.ts` |
| 11 | HIGH | ⏸ Deferred | Auth | JWT expiry is 7 days with no refresh token rotation | `app.module.ts:81` |
| 12 | HIGH | ✅ Fixed | CORS | Production CORS passes through `*` wildcard if `CORS_ORIGIN` env is `*` | `main.ts` |
| 13 | HIGH | ⏸ Deferred | CORS | WebSocket gateway CORS allows all origins unconditionally | `notifications/notification.gateway.ts:12-14` |
| 14 | HIGH | ✅ Fixed | Webhooks | No replay-attack prevention on webhook endpoint | `webhooks/safehaven-webhook.service.ts` |
| 15 | HIGH | ✅ Fixed | Input Validation | Pagination `sort` field accepts any string — field enumeration risk | `common/dtos/pagination.dto.ts` |
| 16 | HIGH | ✅ Fixed | DoS | 15 MB request body limit applied globally to all routes | `main.ts` |
| 17 | MEDIUM | ✅ Fixed | Logging | OTP value logged in plaintext in dev mode | `auth/services/otp.service.ts` |
| 18 | MEDIUM | ✅ Fixed | Auth | Deprecated `LoginDto` still present in codebase | `auth/dtos/auth.dto.ts:49-58` |
| 19 | MEDIUM | ✅ Fixed | Auth | OTP field has no length/digit-only validation | `auth/dtos/auth.dto.ts:36-46` |
| 20 | MEDIUM | ✅ Fixed | Cryptography | Weak temp admin password via `Math.random().toString(36)` | `admin/services/admin.service.ts:51` |
| 21 | MEDIUM | ✅ Fixed | Authorization | `ADMIN` role can invite other admins (same role set as SUPER_ADMIN) | `admin/controllers/admin.controller.ts:40` |
| 22 | MEDIUM | ✅ Fixed | Transport | Helmet used with default settings; HSTS not hardened | `main.ts:96` |
| 23 | MEDIUM | ✅ Fixed | Logging | `NODE_ENV` env string comparison fragile for dev-mode detection | `auth/services/otp.service.ts` |
| 24 | LOW | 🔴 Open | Auth | `POST /auth/login/check` reveals account existence by design | `auth/controllers/auth.controller.ts:55` |
| 25 | LOW | ⏸ Deferred | Audit | No audit log for admin account creation or role changes | `admin/services/admin.service.ts` |
| 26 | LOW | ✅ Fixed | Config | No startup validation of critical env vars (`MONGO_URL`, `JWT_SECRET`, etc.) | `app.module.ts` |

---

## Detailed Findings

---

### CRIT-01 — No Rate Limiting on Any Endpoint

**File:** All controllers
**Severity:** CRITICAL
**Status:** ✅ **Fixed** — `@nestjs/throttler@6.5.0` installed; `ThrottlerGuard` applied globally; per-endpoint overrides in place.

**What was done:**
- Registered `ThrottlerModule.forRoot` in `app.module.ts` with a 100 req/min default.
- Applied `ThrottlerGuard` as a global `APP_GUARD` covering all routes.
- Added `@Throttle()` overrides on all sensitive public endpoints:

| Endpoint | Limit |
|---|---|
| `POST /auth/login/check` | 20 req/min |
| `POST /auth/login/authenticate` | 10 req/min |
| `POST /auth/login/otp-verify` | 5 req/min |
| `POST /auth/password/forgot` | 5 req/min |
| `POST /auth/password/reset` | 5 req/min |
| `POST /auth/register` | 10 req/min |
| `POST /auth/register/verify-email` | 10 req/min |
| `POST /admin/invite/cold` | 3 req/min |
| `POST /admin/auth/login/check` | 10 req/min |
| `POST /admin/auth/login/authenticate` | 10 req/min |
| `POST /admin/auth/login/otp-verify` | 5 req/min |

> **Note:** Current storage is in-memory (per-instance). If the app is scaled to multiple instances, upgrade to `@nestjs-throttler/storage-redis` so limits are shared across instances.

---

### CRIT-02 — `Math.random()` Used for OTP Generation

**File:** [auth/services/otp.service.ts](src/app/auth/services/otp.service.ts)
**Severity:** CRITICAL
**Status:** ✅ **Fixed** — `Math.random()` replaced with `crypto.randomInt()` for production.

**What was done:**
- `generate()` now uses `randomInt(100_000, 1_000_000)` from Node's built-in `crypto` module in production.
- In `development` and `staging`, the fixed value `'123456'` is returned to preserve local testing convenience. This is intentional and acceptable as a non-production shortcut.

---

### CRIT-03 — OTP Not Invalidated After Failed Attempts

**File:** [auth/services/auth.service.ts](src/app/auth/services/auth.service.ts), [admin/services/admin.service.ts](src/app/admin/services/admin.service.ts)
**Severity:** CRITICAL
**Status:** ✅ **Fixed** — OTP attempt counter with lockout after 5 failures implemented across all OTP flows.

**What was done:**
- Added `login_otp_attempts` (select: false, default: 0) to both `user.schema.ts` and `admin.schema.ts`.
- Added `security_otp_attempts` (select: false, default: 0) to `user.schema.ts` for password-reset OTP.
- Added `OTP_ATTEMPTS_EXCEEDED = 1006` to `error-codes.enum.ts`.
- On each wrong OTP: counter is incremented.
- On the 5th wrong attempt: OTP and expiry are cleared, counter is reset, `OTP_ATTEMPTS_EXCEEDED` is thrown — user must request a new code from Step 2.
- On success: counter is reset to 0.
- Applies to: user login OTP (`verifyOtp`), user password-reset OTP (`resetPassword`), and admin login OTP (`verifyAdminOtp`).

---

### CRIT-04 — Admin Cold-Invite: No Rate Limit + Plaintext Secret Comparison

**File:** [admin/controllers/admin.controller.ts:27](src/app/admin/controllers/admin.controller.ts#L27), [admin/services/admin.service.ts](src/app/admin/services/admin.service.ts)
**Severity:** CRITICAL
**Status:** ✅ **Fixed** — rate limiting applied (CRIT-01); timing-safe comparison added.

**What was done:**
- The endpoint now falls under the global throttler with a tightened 3 req/min override.
- `coldInviteAdmin` now SHA-256 hashes both the stored secret and the submitted secret before comparing them with `crypto.timingSafeEqual`, eliminating timing oracle attacks.
- The cold-invite remains intentionally unauthenticated (it is how the first SUPER_ADMIN account is bootstrapped). The `ADMIN_SECRET` in `.env` is the single gate.

> **Remaining action:** Ensure `ADMIN_SECRET` in production is a long, randomly generated value and is rotated after the initial bootstrap.

---

### CRIT-05 — Webhook Signature Validation Is Optional

**File:** [webhooks/safehaven-webhook.controller.ts:55](src/app/webhooks/safehaven-webhook.controller.ts#L55)
**Severity:** CRITICAL
**Status:** ⏸ **Deferred** — acknowledged, not yet fixed.

**Risk:** If `SAFEHAVEN_WEBHOOK_SECRET` is absent from the environment, the `if (expectedSecret)` guard is skipped entirely, allowing any unauthenticated caller to POST fake credits/debits.

**Planned remediation:**
1. Remove the `if (expectedSecret)` wrapper — always validate.
2. Add a Joi startup check that throws if `SAFEHAVEN_WEBHOOK_SECRET` is not set.
3. Upgrade to HMAC-SHA256 signature verification if SafeHaven supports it.

> **Workaround until fixed:** Confirm `SAFEHAVEN_WEBHOOK_SECRET` is set in all environments and in the deployment config. A missing value today means zero webhook auth.

---

### CRIT-06 — Weak Temporary Admin Password Sent in Email

**File:** [admin/services/admin.service.ts:52](src/app/admin/services/admin.service.ts#L52)
**Severity:** CRITICAL
**Status:** ✅ **Fixed** — `Math.random()` replaced with `crypto.randomBytes()`.

**What was done:**
- Temporary password now generated as `randomBytes(16).toString('base64url').slice(0, 20)` — approximately 120 bits of entropy vs ~51 bits previously.
- The password is still emailed in the invitation (invite-link flow deferred for later). Admin is still instructed to change it immediately on first login.

---

### HIGH-07 — User Enumeration on Identity-Check Endpoints

**File:** [auth/controllers/auth.controller.ts:55](src/app/auth/controllers/auth.controller.ts#L55), [admin/controllers/admin.controller.ts:59](src/app/admin/controllers/admin.controller.ts#L59)
**Severity:** HIGH
**Status:** ⚠️ **Mitigated** — intentional UX design; rate limiting applied.

**Why it remains:** The login flow is a deliberate 3-step UX: (1) check if email exists → show password field, (2) submit email + password, (3) submit OTP. The identity-check response is a feature, not a bug. Changing it to a generic response would break the UI's conditional rendering logic.

**What was done:**
- CRIT-01 rate limits the check endpoint to **20 req/min per IP**, slowing bulk enumeration significantly.

**Suggested future hardening (non-breaking):**
- Trigger a CAPTCHA (hCaptcha or Cloudflare Turnstile) after 3 consecutive check failures from the same IP. The CAPTCHA sits in front of the UX step without changing the response semantics.
- This makes automated enumeration impractical without changing the login flow.

---

### HIGH-08 — Swagger UI Exposed in Production Without Authentication

**File:** [main.ts:156-158](src/main.ts#L156)
**Severity:** HIGH
**Status:** ⏸ **Deferred** — Swagger will be removed entirely in a future sprint.

**Decision:** The team uses Apidog for API documentation and testing. Swagger is redundant and will be removed from `main.ts` entirely rather than gated behind an env check. This eliminates the exposure completely.

**Planned action:** Delete the `SwaggerModule.setup()` block and remove `@nestjs/swagger` from `package.json` dependencies.

---

### HIGH-09 — JWT Secret Not Validated at Startup

**File:** [app.module.ts:79](src/app.module.ts#L79)
**Severity:** HIGH
**Status:** ✅ **Fixed** — startup validation added; app throws on missing or weak secret.

**What was done:**
- `JwtModule.registerAsync` `useFactory` now reads `JWT_SECRET` and throws `Error('JWT_SECRET must be set and at least 32 characters long')` if it is absent or shorter than 32 characters.
- The server will not start with a misconfigured JWT secret — the error surfaces immediately in the startup log rather than silently signing tokens with an empty string.

---

### HIGH-10 — No JWT Algorithm Pinned

**File:** [app.module.ts:78-83](src/app.module.ts#L78)
**Severity:** HIGH
**Status:** ✅ **Fixed** — `HS256` pinned at both sign and verify.

**What was done:**
- Added `algorithm: 'HS256'` to `signOptions` in `JwtModule.registerAsync` (`app.module.ts`).
- Added `{ algorithms: ['HS256'] }` to `jwtService.verifyAsync()` in `JwtAuthGuard` — any token signed with a different algorithm (e.g., `none`, `RS256`) is now rejected outright.

---

### HIGH-11 — JWT Tokens Valid for 7 Days, No Refresh Rotation

**File:** [app.module.ts:81](src/app.module.ts#L81)
**Severity:** HIGH
**Status:** ⏸ **Deferred** — design documented below; implementation pending.

A stolen access token is usable for up to 7 days with no revocation path short of a forced session invalidation.

**How the access + refresh flow would work:**

1. **Access token** — short-lived (15–30 min), signed HS256 JWT, returned in the JSON response body. Used as a `Bearer` token on every protected API call.

2. **Refresh token** — long-lived (7–30 day), opaque random string (`crypto.randomBytes(40).toString('hex')`), stored hashed in MongoDB (`RefreshToken` collection with `userId`, `hashedToken`, `expiresAt`, `sessionId`). Delivered as an **HTTP-only, Secure, SameSite=Strict cookie** — never readable by JavaScript.

3. **`POST /auth/token/refresh`** — public endpoint (no access token required):
   - Reads the refresh token from the cookie.
   - Looks up the hashed token in the DB; rejects if expired, revoked, or not found.
   - **Atomically** deletes the old refresh token record and inserts a new one (rotation — prevents refresh token reuse).
   - Issues a new access token (JSON) + new refresh token (cookie).
   - If the same refresh token is used twice (replay), the second use detects the record is gone — this is a theft signal; optionally revoke all sessions for that user.

4. **Logout** — `POST /auth/logout` deletes the refresh token record from DB and clears the cookie. The existing `SessionService` already handles session revocation on the access token side.

5. **Access token revocation** — because access tokens are short-lived, they do not need a blocklist. The `SessionService` Redis check (`sid` claim) already provides early revocation within the access token's TTL.

**Implementation files needed:**
- `src/app/auth/schemas/refresh-token.schema.ts` — new Mongoose schema
- `src/app/auth/services/refresh-token.service.ts` — create, validate, rotate, revoke
- `src/app/auth/controllers/auth.controller.ts` — add `POST /auth/token/refresh` and update `POST /auth/logout`
- `app.module.ts` — reduce `JWT_EXPIRATION` default from `7d` to `15m`

---

### HIGH-12 — Production CORS Allows Wildcard `*`

**File:** [main.ts:71-72](src/main.ts#L71)
**Severity:** HIGH
**Status:** ✅ **Fixed** — wildcard short-circuit removed; empty `CORS_ORIGIN` now blocks all cross-origin requests.

**What was done:**
- Changed the `CORS_ORIGIN` fallback from `|| '*'` to `|| ''` so an unset var produces an empty allowlist rather than a wildcard.
- Removed the `if (allowedOrigins[0] === '*') { callback(null, true) }` block from the production CORS origin callback — `*` is no longer a recognised special value.
- Added a startup warning when `CORS_ORIGIN` is unset in non-development environments.
- In development (`NODE_ENV=development`), `origin: true` still allows all origins for local testing convenience.

---

### HIGH-13 — WebSocket Gateway CORS Allows All Origins

**File:** [notifications/notification.gateway.ts:12-14](src/app/notifications/notification.gateway.ts#L12)
**Severity:** HIGH
**Status:** ⏸ **Deferred** — acknowledged, not yet fixed.

`cors: { origin: '*' }` is hardcoded in the `@WebSocketGateway` decorator regardless of environment. This allows any origin to establish a WebSocket connection, bypassing the HTTP-layer CORS policy.

**Planned remediation:** Read the same `CORS_ORIGIN` env var and pass the parsed `allowedOrigins` array to `cors.origin` in the decorator options, matching the HTTP CORS policy.

---

### HIGH-14 — No Webhook Replay-Attack Prevention

**File:** [webhooks/safehaven-webhook.service.ts](src/app/webhooks/safehaven-webhook.service.ts)
**Severity:** HIGH
**Status:** ✅ **Fixed** — Redis `SET NX` deduplication added at the top of `handleWebhook`.

**What was done:**
- At the start of `handleWebhook`, a dedup key is built as `webhook:sh:{credit|debit}:{eventId}` where `eventId = data.paymentReference ?? data.sessionId ?? data._id`.
- `CacheService.set(dedupKey, '1', 'EX', 86400, 'NX')` is called atomically — returns `null` if the key already exists.
- If `null` is returned, the webhook is logged as a replay and the handler returns immediately with no further processing.
- The `credit`/`debit` direction prefix prevents collision between a book-transfer debit and credit event that share the same `paymentReference`.
- 24-hour TTL covers SafeHaven's maximum retry window.
- `CacheService` is injectable without adding `RedisModule` to `WebhooksModule` because `RedisModule` is `@Global()`.

---

### HIGH-15 — Pagination `sort` Field Accepts Arbitrary Strings

**File:** [common/dtos/pagination.dto.ts:44](src/common/dtos/pagination.dto.ts#L44)
**Severity:** HIGH
**Status:** ✅ **Fixed** — sort field restricted to an explicit allowlist.

**What was done:**
- Replaced `@IsString()` with `@IsIn(ALLOWED_SORT_FIELDS)` using `class-validator`.
- Exported `ALLOWED_SORT_FIELDS = ['created_at', 'updated_at', 'amount', 'status', 'type'] as const` so the list is a single source of truth reusable across the codebase.
- Any `?sort=` value outside the allowlist is now rejected by the global `ValidationPipe` with a 400 error before reaching the service layer.

---

### HIGH-16 — 15 MB Body Limit Applied Globally

**File:** [main.ts:35-36](src/main.ts#L35)
**Severity:** HIGH
**Status:** ✅ **Fixed** — global JSON body limit reduced to 500 KB.

**What was done:**
- Changed `bodyParser.json({ limit: '15mb' })` and `bodyParser.urlencoded({ limit: '15mb' })` to `'500kb'` in `main.ts`.
- File uploads (KYC documents) go through `FileInterceptor` (multer) as `multipart/form-data`, which has its own per-route size limits (10 MB in `storage.controller.ts`) and is unaffected by the JSON body parser limit.
- 500 KB is generous for any legitimate JSON payload in this API while removing the DoS amplification vector on public auth endpoints.

---

### MEDIUM-17 — OTP Value Logged in Plaintext

**File:** [auth/services/otp.service.ts](src/app/auth/services/otp.service.ts)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — OTP value removed from all log output.

**What was done:**
- `sendEmailVerification` no longer logs the OTP value in any environment.
- Dev/staging skip log now reads `[DEVELOPMENT] Skipping email send for <email>` — no OTP in the message.

---

### MEDIUM-18 — Deprecated `LoginDto` Still Present

**File:** [auth/dtos/auth.dto.ts:49-58](src/app/auth/dtos/auth.dto.ts#L49)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — class deleted; zero remaining imports confirmed.

**What was done:**
- `LoginDto` and its `@deprecated` comment removed from `auth.dto.ts`.
- `IsEmail` import removed (was only used by `LoginDto`).
- `grep` confirmed no other file in `src/` imported `LoginDto`.

---

### MEDIUM-19 — OTP Field Has No Format Validation

**File:** [auth/dtos/auth.dto.ts:36-46](src/app/auth/dtos/auth.dto.ts#L36)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — OTP field now enforces exactly 6 digits.

**What was done:**
- Added `@Length(6, 6)` and `@Matches(/^\d{6}$/)` to the `otp` field in `LoginOtpVerifyDto`.
- `LoginOtpVerifyDto` is reused by both the user and admin login flows, so both are covered by a single change.
- Any payload with a non-6-digit OTP is rejected by the global `ValidationPipe` before it reaches the service layer — no DB lookup occurs.

---

### MEDIUM-20 — Weak Temporary Admin Password Entropy

**File:** [admin/services/admin.service.ts:52](src/app/admin/services/admin.service.ts#L52)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — resolved as part of CRIT-06.

---

### MEDIUM-21 — `ADMIN` Role Can Invite Peer Admins

**File:** [admin/controllers/admin.controller.ts:40](src/app/admin/controllers/admin.controller.ts#L40)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — invite endpoint now restricted to `SUPER_ADMIN` only.

**What was done:**
- Changed `@Roles(UserRole.SUPER_ADMIN, UserRole.ADMIN)` to `@Roles(UserRole.SUPER_ADMIN)` on `POST /admin/invite`.
- A compromised `ADMIN` account can no longer create peer admin accounts — only a `SUPER_ADMIN` session can do so.

---

### MEDIUM-22 — Helmet Used With Default Settings

**File:** [main.ts:96](src/main.ts#L96)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — Helmet hardened with HSTS, CSP, and additional security headers.

**What was done:**
- `hsts`: `maxAge: 31,536,000` (1 year), `includeSubDomains: true`, `preload: true`.
- `contentSecurityPolicy`: restricts `defaultSrc`, `scriptSrc`, `styleSrc`, `imgSrc` to `'self'`; `objectSrc` and `frameAncestors` set to `'none'`; `upgradeInsecureRequests` enabled.
- `crossOriginEmbedderPolicy`, `crossOriginOpenerPolicy` (`same-origin`), `crossOriginResourcePolicy` (`same-origin`) — defends against Spectre-class side-channel attacks.
- `referrerPolicy`: `strict-origin-when-cross-origin`.
- `permittedCrossDomainPolicies`: `none`.

> If the app serves any embedded content or fonts from a CDN, the CSP `imgSrc` / `styleSrc` directives will need to be extended accordingly.

---

### MEDIUM-23 — `NODE_ENV` Comparison Fragile

**File:** [auth/services/otp.service.ts](src/app/auth/services/otp.service.ts)
**Severity:** MEDIUM
**Status:** ✅ **Fixed** — env check normalised and extended to `staging`.

**What was done:**
- `generate()` and `sendEmailVerification()` both now check for `'development'` or `'staging'` using a local `env` variable, eliminating repeated `configService.get()` calls.
- The dev shortcut (`'123456'`) is intentionally preserved for `development` and `staging`; production always uses `crypto.randomInt`.

---

### LOW-24 — Login Check Reveals Account Existence by Design

**File:** [auth/controllers/auth.controller.ts:41-57](src/app/auth/controllers/auth.controller.ts#L41)
**Severity:** LOW
**Status:** 🔴 **Open**

`POST /auth/login/check` is a UX step that intentionally confirms whether an identity exists. Rate limiting (CRIT-01) slows enumeration but does not eliminate it.

**Planned remediation:** Document the trade-off. Consider removing the step in a future UX iteration and folding identity + password into one round trip.

---

### LOW-25 — No Audit Log for Admin Lifecycle Events

**File:** [admin/services/admin.service.ts](src/app/admin/services/admin.service.ts)
**Severity:** LOW
**Status:** ⏸ **Deferred** — acknowledged, not yet implemented.

Admin creation, login, and role changes are only written to the application logger — not to an immutable audit trail.

**Planned remediation:** Emit events to a dedicated `AuditLog` Mongoose collection (or external SIEM) for every admin creation, login, and role change.

---

### LOW-26 — No Startup Validation of Critical Env Vars

**File:** [app.module.ts](src/app.module.ts)
**Severity:** LOW
**Status:** ✅ **Fixed** — Joi schema added to `ConfigModule.forRoot`; app fails fast on misconfiguration.

**What was done:**
- Installed `joi@18.2.1`.
- Added `validationSchema` to `ConfigModule.forRoot` validating:
  - `NODE_ENV` — required; must be `development`, `staging`, or `production`.
  - `MONGO_URL` — required URI string.
  - `JWT_SECRET` — required, minimum 32 characters.
  - `ADMIN_SECRET` — required, minimum 16 characters.
  - Redis — requires at least one of `REDIS_URL` or `REDIS_HOST` (`.or()` constraint).
- `allowUnknown: true` so unrelated env vars (API keys, etc.) do not cause false failures.
- `abortEarly: false` so all missing vars are reported together in a single startup error, not one at a time.

> `SAFEHAVEN_WEBHOOK_SECRET` is intentionally excluded from the schema per project decision.

---

## Remediation Roadmap

### Sprint 1 — Stop the Bleeding (CRITICAL) ✅ Complete

| # | Task | Status |
|---|------|--------|
| 1 | Install `@nestjs/throttler`; apply global + per-route limits | ✅ Done |
| 2 | Replace `Math.random()` with `crypto.randomInt()` for OTP (production only) | ✅ Done |
| 3 | Replace `Math.random()` with `crypto.randomBytes()` for admin temp password | ✅ Done |
| 4 | Add OTP failure counter and lockout after 5 attempts | ✅ Done |
| 5 | Use `crypto.timingSafeEqual` for `ADMIN_SECRET` comparison on cold invite | ✅ Done |
| 6 | Make `SAFEHAVEN_WEBHOOK_SECRET` mandatory; fail startup if absent | ⏸ Deferred |

---

### Sprint 2 — High-Priority Hardening

| # | Task | Status | Files |
|---|------|--------|-------|
| 7 | Swagger: remove entirely (Apidog used instead) | ⏸ Deferred | `main.ts:156` |
| 8 | Validate `JWT_SECRET` length (≥ 32 chars) at startup; pin `algorithm: 'HS256'` | ✅ Done | `app.module.ts`, `jwt-auth.guard.ts` |
| 9 | Reduce JWT access token to 15 min; add refresh token flow | ⏸ Deferred | `app.module.ts`, new `auth/refresh` endpoint |
| 10 | Remove wildcard `*` pass-through from production CORS | ✅ Done | `main.ts` |
| 11 | Restrict WebSocket gateway CORS to the same `allowedOrigins` list | ⏸ Deferred | `notification.gateway.ts:12` |
| 12 | Add Redis-backed webhook replay prevention (SET NX + 24h TTL) | ✅ Done | `safehaven-webhook.service.ts` |
| 13 | Whitelist allowed sort fields in `PaginationDto` | ✅ Done | `pagination.dto.ts` |
| 14 | Reduce global JSON body limit from 15 MB to 500 KB | ✅ Done | `main.ts` |

---

### Sprint 3 — Medium / Defence-in-Depth

| # | Task | Status | Files |
|---|------|--------|-------|
| 15 | Delete deprecated `LoginDto`; verify zero usages | ✅ Done | `auth.dto.ts` |
| 16 | Add `@Length(6,6) @Matches(/^\d{6}$/)` to OTP fields in all DTOs | ✅ Done | `auth.dto.ts` |
| 17 | Restrict admin invite to `SUPER_ADMIN` only | ✅ Done | `admin.controller.ts` |
| 18 | Harden Helmet: HSTS, CSP, CORP, COOP, referrer policy | ✅ Done | `main.ts` |

---

### Sprint 4 — Low / Compliance

| # | Task | Status | Files |
|---|------|--------|-------|
| 19 | Add Joi startup validation for all required env vars | ✅ Done | `app.module.ts` |
| 20 | Implement immutable admin audit log collection | ⏸ Deferred | new `audit/admin-audit.service.ts` |
| 21 | Document user-enumeration trade-off for `POST /auth/login/check` | 🔴 Open | `ENDPOINTS.md` |

---

## Notes for Pen Testers

The following endpoints remain highest-priority targets for a live engagement:

- `POST /api/v1/admin/invite/cold` — ADMIN_SECRET brute-force (mitigated: 3 req/min rate limit + `timingSafeEqual`; still targeted if secret is weak)
- `POST /api/v1/webhooks/safehaven` — spoofable if `SAFEHAVEN_WEBHOOK_SECRET` is unset (CRIT-05, deferred — confirm env var is set in all environments)
- `GET /docs` — full API schema disclosure (HIGH-08, deferred — removal planned)
- `POST /api/v1/auth/login/otp-verify` — OTP brute-force: rate-limited to 5 req/min + locked after 5 failures
- `GET /api/v1/auth/login/check` — user enumeration by design; rate-limited to 20 req/min (HIGH-07, mitigated)
- WebSocket endpoint — CORS allows all origins unconditionally (HIGH-13, deferred)
