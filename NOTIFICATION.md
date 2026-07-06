# BridgePay Notification System

This document covers how the notification system works end-to-end — from the moment a service
enqueues a notification to what the frontend engineer needs to implement on the client side.
Read this before touching anything in `src/app/notifications/`.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Delivery Channels](#2-delivery-channels)
3. [Notification Schema](#3-notification-schema)
4. [Activity Types & Email Behaviour](#4-activity-types--email-behaviour)
5. [Security Email Logic](#5-security-email-logic)
6. [REST API](#6-rest-api)
7. [Frontend Integration (Web / Socket.io)](#7-frontend-integration-web--socketio)
8. [Mobile Integration (Expo Push)](#8-mobile-integration-expo-push)

---

## 1. Architecture Overview

Every notification follows the same path regardless of what triggered it:

```
Any Service
    │
    │  notificationService.enqueueNotification(payload)
    ▼
┌─────────────────────────────┐
│   BullMQ Queue              │   Redis-backed, async
│   "notifications"           │   3 retries, exponential backoff
└──────────────┬──────────────┘
               │  NotificationProcessor picks it up
               ▼
┌──────────────────────────────────────────────────────┐
│  Step 1: Save to MongoDB (notifications collection)   │
│           → persists for REST polling / history       │
│                                                      │
│  Step 2: Emit via Socket.io (web client only)         │
│           → real-time push to connected client        │
│           → non-fatal: failure here never blocks email│
│                                                      │
│  Step 3: Send FCM push via Expo (mobile app only)     │
│           → one push per registered device token      │
│           → non-fatal: failure here never blocks email│
│           → stale/uninstalled-app tokens are removed  │
│             automatically (see Section 2)             │
│                                                      │
│  Step 4: Send Email                                   │
│           → template selected by activity_type        │
│           → some types are not emailed (KYC, SYSTEM)  │
└──────────────────────────────────────────────────────┘
```

The web client and the mobile app receive the *same* notification through two entirely separate
channels — the web client is not listening for FCM push, and the mobile app is not connected to
the Socket.io namespace. Both are gated by the same `notification_preferences` (Section 6/8), and
both only fire if the recipient is a `user` — `assistant` recipients only get the Socket.io step
(they have no mobile app).

The queue is configured with:

| Setting | Value |
|---|---|
| Attempts | 3 |
| Backoff | Exponential, starting at 1 s |
| On success | Job removed |
| On failure | Job kept (for inspection / manual replay) |

---

## 2. Delivery Channels

### MongoDB (persisted record)

Every notification is written to the `notifications` collection first, before Socket.io or email.
This is the source of truth for the notification bell / history screen. Even if the user is
offline when a notification fires, they will see it the next time they open the app and call
`GET /notifications`.

### Socket.io (real-time push)

The server runs a Socket.io namespace at `/notifications`. On connection, the server validates
the client's JWT and joins the socket to a room named `user:<userId>`. All notifications for
that user are emitted to that room with the event name `"notification"`.

The Socket.io step is wrapped in its own try-catch. If the user is offline, or if the WebSocket
server has a temporary error, the failure is logged as a warning and the processor continues to
send the email. A missing WebSocket connection will never prevent the email from being sent.

### Push Notification (FCM via Expo — mobile only)

The mobile app (`bridgepay-mobile`, built with Expo) registers for push using
`expo-notifications`, which produces an **Expo push token**
(`ExponentPushToken[...]`) — this is *not* a raw FCM or APNs device token, and cannot be handed
directly to `firebase-admin` or Apple's APNs. Sending to it requires either Expo's push HTTP API
or the `expo-server-sdk` npm package, which is what `PushNotificationService`
(`src/app/notifications/services/push-notification.service.ts`) uses under the hood.

**Token registration**: each signed-in device registers its token via
`PATCH /users/fcm-token` and can remove just its own token via `DELETE /users/fcm-token` (e.g. on
logout). Tokens are stored as an array on the user document (`fcmTokens: string[]`) — a user
signed into BridgePay on two phones gets pushes on both, not just whichever logged in last. See
[Section 6](#6-rest-api) for the request/response shape.

**Sending**: `PushNotificationService.sendToTokens()` validates each token with
`Expo.isExpoPushToken()`, sends one Expo push message addressed to all of the user's valid tokens
at once, and returns a `{ receiptId, token }` pair for each device that accepted the message.

**Stale token cleanup**: Expo can reject a token immediately (`DeviceNotRegistered` in the initial
send ticket) or only report it later via the receipt API. To catch both:
- An immediate check runs right after sending.
- A delayed job (`check-push-receipts`, scheduled 15 minutes out via the same BullMQ queue) polls
  Expo's receipt endpoint for each `receiptId` and clears any token that comes back
  `DeviceNotRegistered` (uninstalled app, revoked notification permission, factory-reset device,
  etc.) — `$pull`-ed from `fcmTokens` so it never gets an unnecessary send attempt again.

**Deep-link payload**: every push carries a `data` object so the mobile app can route the tap to
the right screen without an extra API round-trip:

```json
{
  "notificationId": "664abc123...",
  "type": "transfer",       // same enum as activity_type: transfer | credit | security | kyc | account
  "referenceId": "664def..." // the linked transaction/request _id, empty string if none
}
```

See [Section 8](#8-mobile-integration-expo-push) for how the mobile client consumes this.

### Email

After the push/socket steps, a transactional email is sent. The template and subject line are
chosen based on `activity_type` (see [Section 4](#4-activity-types--email-behaviour)).

---

## 3. Notification Schema

```
notifications collection
──────────────────────────────────────────────────────────────────
receiver_id       string        User ID of the recipient
activity_type     enum          See activity types below
title             string        Short notification title
message           string        Human-readable message body
is_read           boolean       Default false
metadata          object        Extra context — varies by type
reference_id      ObjectId?     Links to a transaction _id (optional)
reference_type    string?       e.g. "transaction" (optional)
createdAt         Date          Auto-set by timestamps
updatedAt         Date          Auto-set by timestamps
```

Indexes:
- `{ receiver_id: 1, is_read: 1 }` — for unread count queries
- `{ createdAt: -1 }` — for sorted history queries

Separately, on the **User** document (`src/app/users/schemas/user.schema.ts`):

```
fcmTokens         string[]      Expo push tokens, one per registered device (default [])
```

This is what `PushNotificationService` reads to know where to send FCM push notifications for
that user — see [Section 2](#2-delivery-channels).

---

## 4. Activity Types & Email Behaviour

| `activity_type` | When it is used | Email sent? | Email subject |
|---|---|---|---|
| `transfer` | Money sent by the user (debit) | Yes, only if title includes "successful" | `Debit Alert: <title>` |
| `credit` | Money received / wallet credited | Yes | `Credit Alert: <title>` |
| `security` | Login, password change, PIN events | Yes | Varies — see Section 5 |
| `account` | Registration welcome, username, address | Yes | Welcome email or profile update email |
| `kyc` | Identity verification, tier, documents | No | — |
| `system` | System-wide / fallback | No | — |

### Notifications emitted per event

| Event | Recipient | `activity_type` | Title |
|---|---|---|---|
| Registration complete | New user | `account` | "Welcome to BridgePay!" |
| Login (any) | User | `security` | "Successful Login" |
| Book transfer sent | Sender | `transfer` | "Transfer Successful" |
| Book transfer received | Recipient | `credit` | "Funds Received" |
| NIP transfer sent | Sender | `transfer` | "Transfer Successful" |
| NIP transfer failed | Sender | `transfer` | "Transfer Failed" |
| Inbound deposit | Account owner | `credit` | "Wallet Credited" |
| Username set | User | `account` | "Username Updated" |
| Address updated | User | `account` | "Address Updated" |
| PIN created | User | `security` | "Transaction PIN Created" |
| PIN changed | User | `security` | "Transaction PIN Changed" |
| PIN reset | User | `security` | "Transaction PIN Reset" |

---

## 5. Security Email Logic

Security emails are driven by `metadata.login_type` on the notification payload:

| `metadata.login_type` | Email sent | Template |
|---|---|---|
| `"trusted"` | Yes | "Successful Login" — confirms login time |
| `"new_ip"` | Yes | "New Login Detected" — warning with IP address from `metadata.ip_address` |
| missing / anything else | Yes | Generic security confirmation using `title` + `message` |

This means when enqueuing a security notification, you control which email template fires
by setting `metadata.login_type`. Example from `registration.service.ts`:

```ts
await this.notificationService.enqueueNotification({
  receiver_id: userId,
  activity_type: NotificationActivityType.SECURITY,
  title: 'Successful Login',
  message: 'You successfully logged into your BridgePay account.',
  metadata: { login_type: 'trusted', ip_address: ipAddress ?? null },
});
```

---

## 6. REST API

### Get notifications (paginated)

```
GET /api/v1/notifications
Authorization: Bearer <access_token>
```

Query parameters:

| Param | Type | Default | Description |
|---|---|---|---|
| `page` | number | 1 | Page number |
| `limit` | number | 20 | Items per page |

Response:

```json
{
  "status": "success",
  "message": "Notifications retrieved successfully",
  "data": {
    "docs": [
      {
        "_id": "664abc123...",
        "receiver_id": "663xyz...",
        "activity_type": "transfer",
        "title": "Transfer Successful",
        "message": "Your transfer of ₦5,000 to JOHN DOE was successful.",
        "is_read": false,
        "metadata": {},
        "reference_id": "664def...",
        "reference_type": "transaction",
        "createdAt": "2026-05-10T12:34:56.000Z",
        "updatedAt": "2026-05-10T12:34:56.000Z"
      }
    ],
    "totalDocs": 42,
    "limit": 20,
    "totalPages": 3,
    "page": 1,
    "pagingCounter": 1,
    "hasPrevPage": false,
    "hasNextPage": true,
    "prevPage": null,
    "nextPage": 2
  }
}
```

### Register / remove a device push token

```
PATCH /api/v1/users/fcm-token
Authorization: Bearer <access_token>
Body: { "fcmToken": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]" }
```

Adds the token to the user's `fcmTokens` array (deduped — safe to call again with the same
token). Call this once per app session after notification permission is granted.

```
DELETE /api/v1/users/fcm-token
Authorization: Bearer <access_token>
Body: { "fcmToken": "ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]" }
```

Removes just this device's token — e.g. on logout, or when the user disables push notifications
in Settings. Requires the token value itself (not a blanket "clear all"), so other devices signed
into the same account keep receiving pushes.

---

## 7. Frontend Integration (Web / Socket.io)

### Package

```bash
npm install socket.io-client
# or
yarn add socket.io-client
# or
pnpm add socket.io-client
```

Use `socket.io-client@4.x` — this matches the server's `socket.io@4.x`.

### Connection details

| Setting | Value |
|---|---|
| Server URL | `https://api.bridgepay.com.ng` (your API base URL) |
| **Namespace** | `/notifications` — mandatory, connecting to `/` will not work |
| Auth method | `auth: { token: "<JWT>" }` passed in handshake options |
| Real-time event | `"notification"` |

### Step 1 — Notification socket module

Create a dedicated module to manage the socket lifecycle:

```ts
// lib/notification-socket.ts
import { io, Socket } from 'socket.io-client';

const API_URL = 'https://api.bridgepay.com.ng';

let socket: Socket | null = null;

export function connectNotifications(accessToken: string): Socket {
  // Disconnect any previous socket (e.g. on token refresh / re-login)
  if (socket) {
    socket.disconnect();
  }

  socket = io(`${API_URL}/notifications`, {
    auth: {
      token: accessToken,  // JWT from your login/refresh response
    },
    transports: ['websocket', 'polling'], // websocket first, polling as fallback
    reconnection: true,
    reconnectionAttempts: 5,
    reconnectionDelay: 2000,
  });

  socket.on('connect', () => {
    console.log('[notifications] connected:', socket?.id);
  });

  socket.on('connect_error', (err) => {
    console.error('[notifications] connection error:', err.message);
    // If the JWT has expired, err.message will indicate auth failure.
    // Trigger your token refresh logic here and reconnect.
  });

  socket.on('disconnect', (reason) => {
    console.log('[notifications] disconnected:', reason);
  });

  return socket;
}

export function onNotification(
  callback: (notification: BridgePayNotification) => void,
) {
  socket?.on('notification', callback);
}

export function offNotification(
  callback: (notification: BridgePayNotification) => void,
) {
  socket?.off('notification', callback);
}

export function disconnectNotifications() {
  socket?.disconnect();
  socket = null;
}

export interface BridgePayNotification {
  id: string;
  activity_type: 'transfer' | 'credit' | 'security' | 'account' | 'kyc' | 'system';
  title: string;
  message: string;
  createdAt: string;          // ISO date string
  is_read: boolean;
  metadata: Record<string, unknown>;
}
```

### Step 2 — Connect after login

Call `connectNotifications` as soon as you have a valid access token — typically right after
the login API response, or when the app starts and the user is already authenticated.

```ts
// In your login handler
const response = await api.post('/auth/login', { email, password });
const { access_token } = response.data;

saveTokens(access_token);
connectNotifications(access_token);
```

### Step 3 — Listen for incoming notifications (React example)

```tsx
// components/NotificationProvider.tsx
import { useEffect } from 'react';
import {
  connectNotifications,
  onNotification,
  offNotification,
  disconnectNotifications,
  BridgePayNotification,
} from '@/lib/notification-socket';

interface Props {
  accessToken: string | null;
  children: React.ReactNode;
}

export function NotificationProvider({ accessToken, children }: Props) {
  useEffect(() => {
    if (!accessToken) return;

    connectNotifications(accessToken);

    function handleNotification(notification: BridgePayNotification) {
      // 1. Show an in-app toast / push to notification store
      console.log('New notification:', notification.title);

      // 2. Increment unread badge count
      // 3. Play a sound if desired
    }

    onNotification(handleNotification);

    return () => {
      offNotification(handleNotification);
      disconnectNotifications();
    };
  }, [accessToken]); // re-runs when the token changes (login / logout / refresh)

  return <>{children}</>;
}
```

Wrap this at the root of your app, above any screen that needs to receive real-time notifications.

### Step 4 — Handle token expiry

When the JWT expires, the Socket.io connection will fail with a `connect_error`. You should
handle this alongside your normal token refresh flow:

```ts
socket.on('connect_error', async (err) => {
  if (err.message.includes('jwt') || err.message.includes('Unauthorized')) {
    try {
      const newToken = await refreshAccessToken();
      connectNotifications(newToken); // reconnect with the new token
    } catch {
      // Refresh also failed — redirect to login
      logout();
    }
  }
});
```

### Step 5 — Disconnect on logout

```ts
async function logout() {
  disconnectNotifications();  // close the socket before clearing auth
  clearAuthTokens();
  router.push('/login');
}
```

### Step 6 — Notification bell / history (REST polling)

The REST endpoint is the source of truth for the notification list screen. Fetch it on mount
and after receiving a real-time notification to keep the list fresh:

```ts
// Fetch paginated notifications
async function fetchNotifications(page = 1, limit = 20) {
  const response = await api.get('/notifications', {
    params: { page, limit },
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return response.data; // { docs, totalDocs, totalPages, hasNextPage, ... }
}
```

A common pattern is to use REST for the initial list load and Socket.io to prepend new items
in real-time without a full re-fetch.

### Step 7 — Unread badge count

The `is_read` field on each notification tells you whether the user has read it.
Query the REST endpoint and count `docs.filter(n => !n.is_read).length` for the badge.

> Note: there is currently no `PATCH /notifications/:id/read` endpoint. If you need mark-as-read
> functionality, ask the backend team to add it.

---

### Quick reference

```
Socket URL:   https://api.bridgepay.com.ng/notifications
Auth:         handshake auth.token = "<JWT>"
Event:        "notification"
Payload:      { id, activity_type, title, message, createdAt, is_read, metadata }

REST:         GET /api/v1/notifications?page=1&limit=20
Auth:         Authorization: Bearer <JWT>
```

---

## 8. Mobile Integration (Expo Push)

This is what `bridgepay-mobile` actually implements — described here so backend changes to the
push payload or `activity_type` enum can be cross-checked against what the client expects.

### Step 1 — Ask for permission and register the token

Done once per install, typically via an opt-in prompt right after first login (not on app open —
asking for permission before the user has a reason to say yes gets it denied more often):

```ts
import * as Notifications from 'expo-notifications';

const { status } = await Notifications.requestPermissionsAsync();
if (status === 'granted') {
  const { data: token } = await Notifications.getExpoPushTokenAsync();
  // token looks like "ExponentPushToken[xxxxxxxxxxxxxxxxxxxx]"
  await api.patch('/users/fcm-token', { fcmToken: token });
}
```

> Expo Go (SDK 53+) no longer supports remote push — `getExpoPushTokenAsync()` will not return a
> usable token there. This only works in a dev-client or EAS build.

### Step 2 — Re-register on every authenticated app start, and on token rotation

Expo tokens can change (reinstall, restore, project changes) while the app is closed, so
re-register on every cold start where a session already exists, in addition to listening for
live rotation while the app is open:

```ts
useEffect(() => {
  if (!accessToken) return;
  getPermissionStatus().then((status) => {
    if (status === 'granted') registerPushToken();
  });
}, [accessToken]);

useEffect(() => {
  if (!accessToken) return;
  const sub = Notifications.addPushTokenListener((tokenData) => {
    api.patch('/users/fcm-token', { fcmToken: tokenData.data });
  });
  return () => sub.remove();
}, [accessToken]);
```

### Step 3 — Android notification channel

Android 8+ requires a channel for heads-up banners and sound — create it once at app load,
before any notification can arrive:

```ts
if (Platform.OS === 'android') {
  Notifications.setNotificationChannelAsync('default', {
    name: 'General',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#9244D4',
    sound: 'default',
  });
}
```

### Step 4 — Handle the notification handler + tap routing

```ts
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldPlaySound: true,
    shouldShowAlert: true,
    shouldShowBanner: true,
    shouldShowList: true,
    shouldSetBadge: false,
  }),
});
```

The `data` payload sent by the server (Section 2) drives deep-linking on tap:

| `data.type` | Client routes to |
|---|---|
| `transfer` / `credit` | Transaction detail screen (`/(transactions)/:referenceId`) |
| `security` | Security settings screen |
| `kyc` / `account` | Personal Info screen |
| anything else | Transactions tab |

Cover all three ways a tap can reach the app:

```ts
// Cold start — app was killed, tap launched it
Notifications.getLastNotificationResponseAsync().then((response) => {
  if (response) routeFromNotification(response);
});

// Backgrounded — app was already running
Notifications.addNotificationResponseReceivedListener((response) => {
  routeFromNotification(response);
});

// Foreground arrival — update state immediately without waiting for a tap
// (e.g. refresh balance the instant a `credit`/`transfer` push lands)
Notifications.addNotificationReceivedListener((notification) => {
  const { type } = notification.request.content.data;
  if (type === 'credit' || type === 'transfer') invalidateBalanceQueries();
});
```

### Step 5 — Remove the token on logout

Removes only this device's entry so other devices signed into the same account keep receiving
pushes:

```ts
async function clearPushToken() {
  const { data: token } = await Notifications.getExpoPushTokenAsync();
  await api.delete('/users/fcm-token', { data: { fcmToken: token } });
}
```

### Quick reference (mobile)

```
Register:   PATCH /api/v1/users/fcm-token   { fcmToken }
Remove:     DELETE /api/v1/users/fcm-token  { fcmToken }
Payload:    { notificationId, type, referenceId }
Type enum:  transfer | credit | security | kyc | account
```
