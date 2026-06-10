# BridgePay — Refresh Token Flow: Frontend Implementation Guide

> **Audience:** Frontend engineers integrating the access + refresh token auth system.
> **Backend context:** Documented in `SECURITY.md` → HIGH-11.
> **Status:** Backend implementation pending. This document defines the contract and explains the options so the frontend is ready when the backend ships.

---

> **Note to the implementing agent / engineer:**
> This document describes the _idea_ and the contract, not a strict recipe.
> Adapt every code snippet to match the patterns already in the frontend codebase —
> the existing API client setup, state management library, router, and token-handling
> utilities should guide the implementation. The important parts are the _what_ and _why_,
> not the exact code shape shown here.

---

## How the Flow Works (Big Picture)

```
Login success
  └─► Backend returns: { accessToken: "eyJ..." }         ← in JSON body
      Backend sets:    Set-Cookie: refresh_token=<opaque> ← HttpOnly cookie, browser handles it

Every API call
  └─► Frontend sends: Authorization: Bearer <accessToken>

accessToken expires (401)
  └─► Frontend calls POST /auth/token/refresh (browser auto-sends cookie)
      ├─ Success: backend returns new { accessToken }, browser gets new cookie
      │   └─► Retry the original failed request with the new token
      └─ Failure: session is dead → redirect to login

Logout
  └─► POST /auth/logout (browser auto-sends cookie)
      Backend: deletes refresh token from DB + clears cookie
      Frontend: clear stored accessToken → redirect to login
```

---

## The Refresh Token: You Never Touch It

The refresh token is delivered as an `HttpOnly` cookie. This means:

- JavaScript **cannot read it** — `document.cookie` will not show it.
- The browser sends it **automatically** on any request to the matching path, as long as you include `withCredentials: true` (Axios) or `credentials: 'include'` (fetch).
- You do not store it, read it, or manage it in any way. The browser does.

**The only thing you manage is the `accessToken`.**

---

## Where to Store the Access Token

This is the key decision. There are three options and each has real trade-offs.

---

### Option 1 — Memory (JavaScript variable / state)

Store the token in a plain variable, React state, Zustand store, or equivalent.

```ts
// auth.store.ts (example with Zustand)
const useAuthStore = create((set) => ({
  accessToken: null,
  setAccessToken: (token) => set({ accessToken: token }),
  clearAccessToken: () => set({ accessToken: null }),
}));
```

**Pros:**
- XSS-proof: a malicious script injected into the page **cannot exfiltrate the token** because it cannot access a JS module's private state without knowing where to look (and even then it would need to traverse your entire store).
- Token disappears on tab close / page refresh — short window of exposure.

**Cons:**
- Token is lost on every page refresh. You must silently call `/auth/token/refresh` on app startup to restore the session.
- Does not survive multiple tabs well without a broadcast mechanism (e.g., `BroadcastChannel`).

**Best for:** High-security financial apps. The silent refresh on startup is a minor UX cost for a significant security gain.

---

### Option 2 — `localStorage` ⭐ Team Preference

Store the token string directly in the browser's `localStorage`.

```ts
localStorage.setItem('access_token', token);
const token = localStorage.getItem('access_token');
localStorage.removeItem('access_token');
```

**Pros:**
- Survives page refreshes with no extra work — token is available immediately on load.
- Works across multiple tabs in the same browser automatically.
- Simple to implement — no startup refresh call needed just to restore state.
- Familiar pattern, easy for the whole team to reason about.

**Cons:**
- **XSS risk:** Any JavaScript running on the page — including injected scripts from a third-party dependency or a successful XSS — can read `localStorage` and steal the access token. This is the canonical reason security purists avoid it.
- That said: if the access token is **short-lived (15 min)**, the blast radius of a stolen token is time-bounded. The refresh token (still in an `HttpOnly` cookie) cannot be stolen via XSS, so the attacker cannot silently extend their access.

**Mitigations when using `localStorage`:**
- Keep the access token TTL short (15 minutes max). A stolen token expires quickly.
- Run a strict Content Security Policy (CSP) to limit what scripts can execute.
- Audit third-party dependencies regularly — supply chain attacks are the realistic XSS vector for modern SPAs.
- On logout, always clear `localStorage` and call `/auth/logout` (to revoke the refresh token server-side) before redirecting.

**Verdict:** Acceptable for this app given short token lifetimes + CSP. The convenience is real and the remaining risk is manageable.

---

### Option 3 — `sessionStorage`

Same as `localStorage` but scoped to the browser tab and cleared when the tab is closed.

```ts
sessionStorage.setItem('access_token', token);
```

**Pros:**
- Does not persist across tabs or after tab close.
- Slightly smaller XSS exposure surface than `localStorage` (shorter-lived).

**Cons:**
- Same XSS vulnerability as `localStorage` — any JS on the page can read it.
- Breaks multi-tab usage: opening the app in a new tab means the user appears logged out.
- Not meaningfully more secure than `localStorage` in practice, but more disruptive to UX.

**Verdict:** Not recommended. Worse UX than `localStorage` without meaningful security gain over it. Memory storage is the correct step up from `localStorage`; `sessionStorage` sits awkwardly in between.

---

## Recommended Setup (adapting to your existing API client)

The patterns below use Axios as a reference. Adapt to whatever HTTP client the frontend already uses.

### 1. Store the access token

```ts
// Using localStorage (team preference)
const TOKEN_KEY = 'bp_access_token';

export function saveToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}
```

### 2. Attach the token to every request

```ts
apiClient.interceptors.request.use((config) => {
  const token = getToken();
  if (token) {
    config.headers['Authorization'] = `Bearer ${token}`;
  }
  return config;
});
```

### 3. Intercept 401s, refresh silently, retry

```ts
let isRefreshing = false;
let failedQueue: Array<{ resolve: (token: string) => void; reject: (err: unknown) => void }> = [];

function processQueue(error: unknown, token: string | null) {
  failedQueue.forEach((p) => (error ? p.reject(error) : p.resolve(token!)));
  failedQueue = [];
}

apiClient.interceptors.response.use(
  (res) => res,
  async (error) => {
    const original = error.config;

    if (error.response?.status !== 401 || original._retry) {
      return Promise.reject(error);
    }

    if (isRefreshing) {
      // Queue concurrent requests while a refresh is already in-flight
      return new Promise((resolve, reject) => {
        failedQueue.push({ resolve, reject });
      }).then((token) => {
        original.headers['Authorization'] = `Bearer ${token}`;
        return apiClient(original);
      });
    }

    original._retry = true;
    isRefreshing = true;

    try {
      // withCredentials sends the HttpOnly refresh token cookie
      const { data } = await axios.post(
        '/api/v1/auth/token/refresh',
        {},
        { withCredentials: true },
      );

      const newToken = data.data.accessToken;
      saveToken(newToken);
      processQueue(null, newToken);

      original.headers['Authorization'] = `Bearer ${newToken}`;
      return apiClient(original);
    } catch (refreshError) {
      processQueue(refreshError, null);
      clearToken();
      // Redirect to login — adapt to your router
      window.location.href = '/login';
      return Promise.reject(refreshError);
    } finally {
      isRefreshing = false;
    }
  },
);
```

> The `failedQueue` pattern is important: if multiple requests fire at the same time and all get a 401, only one refresh call goes to the server. The others wait and retry once the new token arrives.

### 4. On app startup (if using memory storage — skip if using `localStorage`)

If you switch to memory storage later, add this to your app's root bootstrap:

```ts
async function restoreSession() {
  try {
    const { data } = await axios.post(
      '/api/v1/auth/token/refresh',
      {},
      { withCredentials: true },
    );
    saveToken(data.data.accessToken);
  } catch {
    // No valid session — user needs to log in
    clearToken();
  }
}
```

With `localStorage`, this is optional (the token survives the reload) but still useful as a way to validate the token is not expired before the first real API call.

### 5. Logout

```ts
async function logout() {
  try {
    await axios.post('/api/v1/auth/logout', {}, { withCredentials: true });
  } finally {
    clearToken();
    // Redirect to login — adapt to your router
    window.location.href = '/login';
  }
}
```

Always call logout server-side first. If the request fails (network error), still clear the local token and redirect — the refresh token will expire naturally server-side.

---

## Backend Endpoints the Frontend Calls

| Method | Path | `withCredentials` | Purpose |
|--------|------|-------------------|---------|
| `POST` | `/api/v1/auth/login/otp-verify` | No | Returns `accessToken` in body + sets refresh cookie |
| `POST` | `/api/v1/auth/token/refresh` | **Yes** | Rotates tokens; returns new `accessToken` |
| `POST` | `/api/v1/auth/logout` | **Yes** | Revokes refresh token server-side + clears cookie |

All other calls: include `Authorization: Bearer <token>` header, no `withCredentials` needed.

---

## Security Summary

| Threat | Mitigation |
|--------|-----------|
| XSS steals `localStorage` token | Short TTL (15 min) limits damage window; CSP reduces XSS surface |
| XSS steals refresh token | Not possible — `HttpOnly` cookie is invisible to JavaScript |
| CSRF forges a refresh call | Refresh token cookie is `SameSite=Strict` — cross-site requests do not carry it |
| Stolen refresh token reused | Backend rotation detects reuse (record is gone); optionally revokes all sessions |
| Tab close loses session | `localStorage` survives — user stays logged in across restarts |

---

## Decision Record

| Option | XSS risk | Survives refresh | Multi-tab | Recommended |
|--------|----------|-----------------|-----------|-------------|
| Memory | Lowest | No (needs silent refresh on startup) | No (needs BroadcastChannel) | High-security preference |
| **`localStorage`** | **Medium** | **Yes** | **Yes** | **Team preference — acceptable with short TTL** |
| `sessionStorage` | Medium | No | No | Not recommended |
