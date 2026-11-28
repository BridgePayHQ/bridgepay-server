# Telegram alerts for the payment assistant queue (plan)

Status: **planned, not started**. Estimate: about 1 day.

## Why

When a customer's request lands in the queue, assistants are alerted today by:

1. an in-app toast (assistant tab open),
2. a system notification (tab in the background, or browser Web Push with no tab open),
3. an email, only if the request is still unpicked after 5 minutes (at most one per assistant every 30 minutes).

See `src/app/payment-requests/services/payment-request-queue-alerts.service.ts`.

Browser notifications depend on each assistant's device: permission granted, the browser running, Do Not Disturb off, and on iPhone the site added to the Home Screen. Email is slow and easy to miss. A Telegram group gives a second channel that is instant, free, works on every phone, and does not depend on browser settings.

## What it does

- One Telegram group, "BridgePay Assistants", with every active payment assistant in it and a BridgePay bot as a member.
- When a request enters the queue, the bot posts once to the group:

  > 🟣 New payment request: Netflix, USD 15.99
  > Waiting in the queue. [Open the queue](https://assistant.bridgepay.com.ng/queue)

- When someone picks it, the bot edits that message to "✅ Picked", so the group shows which requests are still open.
- If a request is still unpicked after 5 minutes, the bot posts one reminder (same throttle as the email: not per request, and at most one every 30 minutes).

No customer details go to Telegram: only the website name, the amount, and a link. Credentials, the customer's name and the request ID never leave our system.

## Design

### Setup (one-off, by an admin)

1. Create the bot with @BotFather and copy the token.
2. Create the group, add the bot, and make it an admin (it needs this to edit its own messages and to pin).
3. Get the group's chat ID (send a message in the group, then call `getUpdates`).
4. Set on the server (`/var/www/api/.env`):
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_ASSISTANTS_CHAT_ID`
   - `TELEGRAM_ALERTS_ENABLED=true`

If any of these is missing, the feature is off and nothing else changes.

### Server

- `src/common/http/telegram/telegram.service.ts`: a thin client for the Bot API (`sendMessage`, `editMessageText`). Use axios with a 10s timeout and log failures, never throw: Telegram being down must never block the queue or the other alerts.
- `PaymentRequestQueueAlertsService.announce()`: after the existing alerts, post to the group and save the message ID on the request (`telegram_message_id`). It reuses the existing `queue_alerted_at` claim, so it still posts once across server instances.
- Picked, cancelled or refunded: `PaymentRequestEventsService.handle()` already sees every status change. When the status leaves `FUNDED` and the request has a `telegram_message_id`, edit the message ("✅ Picked" or "Cancelled").
- Reminder: hook into `emailWaiting()`, with its own `telegram_reminder_sent_at` throttle in a small settings document (one group, not one per assistant).
- Rate limits: Telegram allows about 20 messages a minute to one group. Queue alerts are far below that; on a 429 response, wait for `retry_after` and send once more.

### Schema

- `PaymentRequest.telegram_message_id?: number`
- One settings value for the group reminder throttle (`telegram_reminder_sent_at`).

### Admin (optional, later)

- A "Send test message" button in admin settings to confirm the bot and chat ID work.
- Show in the admin which assistants joined the group (only if we later switch to per-assistant DMs; see below).

## Alternatives considered

- **Per-assistant Telegram DMs** (each assistant links their account with `/start <code>`): more personal and could respect each assistant's online status, but needs a link flow in the assistant app and settings. Start with the group; revisit if assistants ask for it.
- **WhatsApp Business API**: everyone has WhatsApp, but each message costs money, the message template needs Meta's approval, and setup takes days.
- **SMS** (e.g. Termii): reaches any phone, but costs money for every message and is slower than Telegram.

## Testing

- Unit: `announce()` posts once when two instances race (mock the Telegram client), and does nothing when it's turned off.
- Unit: a Telegram error does not stop the in-app, push or email alerts.
- Manual on staging: fund a request, then check that the post appears, picking it edits the post to "Picked", and a request left unpicked for 5 minutes gets one reminder.

## Rollout

1. Create the bot and group, and add the assistants.
2. Deploy with `TELEGRAM_ALERTS_ENABLED=false`, then use "Send test message".
3. Turn it on, and watch the logs for `Telegram` errors for a day.
