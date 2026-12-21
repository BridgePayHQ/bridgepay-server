# Plan: in-house live support chat

Status: **planned, not built** (Dec 2026). For now, "Chat with us" on the
Help & Support screens opens WhatsApp. This plan replaces that with our own
chat inside the apps, while WhatsApp, phone and email stay as other options.

Target: first reply in **5 minutes on average**, the same figure the apps
already show for chat.

## 1. Scope

**In scope (v1)**

- Text chat between one customer and our support team, plus image and PDF
  attachments (receipts, screenshots).
- Works in the personal mobile app, the business app and the personal web app
  (bridgepay-client).
- An inbox in bridgepay-admin where agents pick up, reply to, transfer and
  close conversations.
- Push or email notice when an agent replies and the customer has left the
  app.
- Context for the agent: who the user is, their KYC tier, and their recent
  transactions. A customer can attach a transaction to a message.
- Office hours and an automatic "we're away" message outside them.
- A CSAT rating (1–5) when a conversation is closed.

**Not in v1:** bots or AI replies, voice and video, chat for people who are
not signed in, and co-browsing.

## 2. Data model (bridgepay-server, `src/app/support-chat/`)

`support_conversations`

| field | notes |
|---|---|
| `owner_type` | `user` or `organisation` (business app) |
| `owner_id` | user id or organisation id |
| `opened_by` | user id (a staff member for an organisation) |
| `channel` | `mobile`, `business`, `web` |
| `status` | `open` (waiting), `assigned`, `pending_customer`, `closed` |
| `assignee_id` | admin id, or null |
| `subject` / `category` | optional; picked from the Help Centre categories |
| `transaction_ref` | optional; the attached transaction |
| `last_message_at`, `first_response_at`, `closed_at` | used for SLA reports |
| `unread_customer`, `unread_agent` | counters |
| `csat` | `{ score, comment, at }` |

Index on `(owner_id, status)`, `(status, last_message_at)` and `assignee_id`.
Each owner can have only one conversation that is not closed. Opening a second
one reopens the existing conversation.

`support_messages`

| field | notes |
|---|---|
| `conversation_id` | indexed |
| `sender_type` | `customer`, `agent`, `system` |
| `sender_id` | |
| `body` | plain text, max 4,000 characters, sanitised |
| `attachments` | `[{ key, mime, size, name }]`: S3 keys only. Pre-signed links are created on read, because stored links expire after 7 days. |
| `client_id` | a UUID made on the device, so a message sent twice is saved once |
| `read_at` | |

Keep messages for 6 years, in line with financial-records retention. They
must not be hard-deleted.

## 3. API

Customer side (JwtGuard; the business app uses its existing org guard):

- `POST /support/conversations`: open a conversation or reopen the current
  one, with `{ category?, transaction_ref?, message }`.
- `GET /support/conversations/current`: get the conversation and its last 50
  messages.
- `GET /support/conversations/:id/messages?before=`: page back through older
  messages.
- `POST /support/conversations/:id/messages`: send `{ body, client_id, attachments? }`.
- `POST /support/attachments`: get a pre-signed upload URL. Allow images and
  PDFs only, up to 5 MB, and run them through the existing storage virus
  scanning or MIME checks.
- `POST /support/conversations/:id/read`
- `POST /support/conversations/:id/rate`: send `{ score, comment? }`.

Admin side (new staff permission `SUPPORT_AGENT`, plus `SUPPORT_LEAD` for
reassigning conversations and seeing reports):

- `GET /admin/support/conversations?status=&assignee=&q=`
- `POST /admin/support/conversations/:id/assign`: assign to yourself or, as a
  lead, to someone else.
- `POST /admin/support/conversations/:id/messages`
- `POST /admin/support/conversations/:id/close`
- `GET /admin/support/canned-replies` plus CRUD for them.
- `GET /admin/support/metrics`: first-response time, resolution time, CSAT,
  and volume per day.

Document every endpoint in ENDPOINTS.md. Rate-limit sending with `@Throttle`
at about 20 messages a minute per user.

## 4. Real time

Reuse the socket.io setup in `notification.gateway.ts`:

- Add a `support` namespace, or new rooms on the existing namespace:
  - `support:conv:<id>` for both sides of a conversation;
  - `support:agents` for the admin inbox, which carries new and updated
    conversations.
- Events: `support.message`, `support.typing`, `support.read`,
  `support.status`.
- Behind more than one API instance, socket.io needs the Redis adapter. Check
  how the current gateway is deployed before relying on fan-out.
- Fallback: the apps poll `GET …/current` every 10 seconds while the chat
  screen is open and the socket is down. This also covers the mobile apps
  while they are in the background.

## 5. Notifications

- Agent reply while the customer is offline: send an Expo push (mobile and
  business) or a web push or in-app notification (client). If the message is
  still unread after 30 minutes, send an email through Resend.
- New conversation with no agent online, or still waiting after 5 minutes:
  alert the support channel (Slack, or email to `SUPPORT_ALERT_EMAILS`).
- Delivery has been the weak link before (see the notification-delivery
  investigation). Log every send and expose the counts in metrics.

## 6. Apps

The **mobile** (`app/support.tsx`), **business** (`app/settings/support.tsx`)
and **client** (`/settings/support`) apps each get these changes:

- A "Live chat" row above WhatsApp in "Chat with us" that opens a chat screen.
  WhatsApp stays as a second option.
- Chat screen:
  - message list with inverted FlatList on mobile and a virtualised list on
    the web;
  - composer and attachment picker;
  - the agent's name and avatar, a typing indicator and read ticks;
  - a "Rate this chat" sheet when the conversation is closed.
- An "Ask about this" action on the transaction receipt opens chat with
  `transaction_ref` already filled.
- An unread badge on the Help & Support entry points.
- A feature flag (`support_chat_enabled` from the server config endpoint), so
  it can be switched on per platform and switched off without a release.

## 7. Admin inbox (bridgepay-admin `/support`)

- Three panes: the queue (Waiting, Mine, All, Closed), the conversation, and
  the customer panel (profile, KYC tier, last 10 transactions, and links to
  their user or organisation page).
- Canned replies, internal notes that the customer never sees, and
  transfer or close actions.
- A sound or browser notification when a new conversation arrives.
- A reports tab built on `/admin/support/metrics`.

## 8. Security and compliance

- Customers can only read their own conversations. A business staff member
  can see their organisation's conversations only if their role allows it.
- Agents see masked account numbers, as on the rest of the admin site.
- Every assignment, transfer and close is recorded through the existing audit
  module.
- Show a banner in the chat: "We will never ask for your PIN, password or
  OTP". Also run a server-side check that warns the agent and the customer if
  a message looks like a PIN or OTP (a 4–6 digit message on its own).

## 9. Delivery plan

| phase | work | estimate |
|---|---|---|
| 1 | Server: schemas, customer and admin APIs, socket events, tests | 1.5 weeks |
| 2 | Admin inbox and metrics | 1 week |
| 3 | Mobile and business chat screens, push | 1.5 weeks |
| 4 | Client chat page | 0.5 week |
| 5 | Pilot with staff, then the flag on for 10% of users, then everyone | 1 week |

Before building, decide:

- support hours;
- how many agents there are, and whether agents also cover WhatsApp;
- whether the business app chat goes to the same queue;
- whether to buy a tool instead (Intercom, Crisp, Freshchat). Buying saves
  building phases 2–4, but costs more per agent seat and keeps customer data
  with an outside company.
