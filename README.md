# BridgePay Server

The backend API for **BridgePay**, a Nigerian digital banking app for individuals and businesses. It powers the BridgePay mobile app, the business (merchant) dashboard, the admin panel, the web client and the in-app assistant.

Money is held by [SafeHaven](https://safehavenmfb.com): every user has a SafeHaven sub-account (their real account number), and this server keeps the ledger, rules and product logic on top of it.

## What it does

| Area | Module(s) |
|---|---|
| Sign-up, login, PIN, biometric sign-in, sessions | `auth`, `security`, `users` |
| KYC tiers and identity checks (personal), KYB (businesses) | `users`, `identity-duplicates`, `merchants` |
| Wallets: balance always follows SafeHaven (master / held / saved / owed) | `wallets` |
| Transfers: BridgePay-to-BridgePay and NIP to any Nigerian bank, beneficiaries | `transfers`, `beneficiaries` |
| Transaction history, metrics, receipts | `transactions` |
| Bills: airtime, data, electricity, cable | `bills` |
| Savings goals | `savings` |
| Payment requests, payment links, giving | `payment-requests`, `giving` |
| Business accounts: staff, approvals, settlement accounts | `merchants` |
| Fees, pricing and referrals | `pricing`, `referral` |
| Push, email, web push and real-time notifications | `notifications` |
| Admin back office and audit log | `admin`, `audit` |
| Provider webhooks and health checks | `webhooks`, `provider-health` |

The full endpoint reference (160+ endpoints) is in [ENDPOINTS.md](ENDPOINTS.md).

## Tech stack

- **NestJS 11** on Node.js 20, written in TypeScript
- **MongoDB** with Mongoose
- **Redis** + **BullMQ** for queues and scheduled jobs
- **Socket.IO** for real-time updates
- **AWS S3** for file storage, **Mailjet** for email, **Expo** for push notifications
- **Sentry** for errors and profiling
- **Bun** for installs and scripts; Docker for deployment

## Getting started

You need Bun, Node.js 20+, MongoDB and Redis.

```bash
bun install
cp .env.example .env   # fill in Mongo, Redis, JWT and provider keys
bun dev                # http://localhost:3300
```

Routes are served under `/api/v1/...`.

| Command | What it does |
|---|---|
| `bun dev` | Start with watch mode |
| `bun run build` | Compile to `dist/` |
| `bun run prod` | Run the compiled build |
| `bun run lint` / `bun run format` | ESLint / Prettier |
| `bun run test` | Unit and integration tests (Jest) |
| `bun run test:e2e` | End-to-end tests |

To run with Docker: `docker compose up -d --build` (reads `.env`).

## Project layout

```
src/
  app/        feature modules (auth, wallets, transfers, bills, savings, merchants, ...)
  common/     guards, decorators, interceptors, pipes, shared utils
  config/     environment and provider config
  database/   database setup
  templates/  email templates
scripts/      one-off maintenance and migration scripts
test/         e2e tests
```

## Further reading

- [TRANSACTION.md](TRANSACTION.md): how money moves: deposits, book transfers, NIP transfers, rollbacks, idempotency
- [WALLET_BALANCE_MODEL.md](WALLET_BALANCE_MODEL.md): how the available balance is worked out
- [AUTH_GUIDE.md](AUTH_GUIDE.md): authentication flows
- [NOTIFICATION.md](NOTIFICATION.md): notification channels
- [NEST_CODING_STYLE.md](NEST_CODING_STYLE.md): coding conventions for this repo
