# BridgePay Transaction System

This document covers the complete lifecycle of money movement in BridgePay — from deposits through
webhooks to book transfers and outbound NIP transfers. Read this before touching anything in
`src/app/transfers/`, `src/app/webhooks/`, or `src/app/transactions/`.

---

## Table of Contents

1. [Architecture Overview](#1-architecture-overview)
2. [Data Models](#2-data-models)
3. [Balance Units (Kobo vs Naira)](#3-balance-units-kobo-vs-naira)
4. [Transaction Types & Modes](#4-transaction-types--modes)
5. [Deposit Flow (Inbound)](#5-deposit-flow-inbound)
6. [Book Transfer Flow (BridgePay → BridgePay)](#6-book-transfer-flow-bridgepay--bridgepay)
7. [NIP Transfer Flow (BridgePay → External Bank)](#7-nip-transfer-flow-bridgepay--external-bank)
8. [Rollback & Error Handling](#8-rollback--error-handling)
9. [Idempotency](#9-idempotency)
10. [Notifications](#10-notifications)
11. [SafeHaven Webhook Events](#11-safehaven-webhook-events)

---

## 1. Architecture Overview

BridgePay uses a **SafeHaven-backed ledger**. SafeHaven is the custodian of all actual funds.
Every user has a SafeHaven virtual subaccount (their external-facing account number) and an
internal BridgePay wallet (a balance cache in MongoDB kept in kobo).

### Source of truth

**SafeHaven's `accountBalance`** (from `GET /accounts/{safehaven_id}`) is the authoritative
balance for all display and transfer validation purposes. The internal wallet is a cache that
is synced upward from SafeHaven on every dashboard load — it is never synced downward
programmatically (debits on SafeHaven are reflected instantly by the atomic wallet debit at
transfer time; credits are reflected by webhooks or the next dashboard load, whichever comes first).

```
┌────────────────────────────────────────────────────────────────────────┐
│                           BRIDGEPAY SYSTEM                             │
│                                                                        │
│  ┌─────────────────┐    ┌─────────────────┐    ┌─────────────────┐    │
│  │     User A      │    │     User B      │    │     User C      │    │
│  │  Internal       │    │  Internal       │    │  Internal       │    │
│  │  Wallet (cache) │    │  Wallet (cache) │    │  Wallet (cache) │    │
│  └────────┬────────┘    └────────┬────────┘    └────────┬────────┘    │
│           │ synced from           │ synced from           │ synced from │
│           │ (dashboard load)      │ (dashboard load)      │            │
└───────────┼───────────────────────┼───────────────────────┼────────────┘
            │                       │                       │
┌───────────┼───────────────────────┼───────────────────────┼────────────┐
│           ▼                       ▼                       ▼            │
│  ┌────────────────┐    ┌────────────────┐    ┌────────────────┐        │
│  │  SafeHaven     │    │  SafeHaven     │    │  SafeHaven     │        │
│  │  Subaccount A  │    │  Subaccount B  │    │  Subaccount C  │        │
│  │  accountBalance│    │  accountBalance│    │  accountBalance│        │
│  │  = SOURCE OF   │    │  = SOURCE OF   │    │  = SOURCE OF   │        │
│  │    TRUTH       │    │    TRUTH       │    │    TRUTH       │        │
│  └────────────────┘    └────────────────┘    └────────────────┘        │
│                                                                        │
│                            SAFEHAVEN MFB                               │
└────────────────────────────────────────────────────────────────────────┘
```

**Key rules:**

| Concern | Where it lives |
|---|---|
| Authoritative balance (display) | SafeHaven `accountBalance` — fetched live on every dashboard load |
| Internal wallet | MongoDB `wallets` collection (kobo) — cache, synced upward from SafeHaven |
| User receiving address | SafeHaven subaccount number |
| Outbound NIP debit source | Sender's own SafeHaven subaccount |
| Book transfer execution | SafeHaven intra-bank NIP between two subaccounts |
| Transfer completion | Synchronous — COMPLETED as soon as SafeHaven accepts |
| Webhook role | Bonus idempotent recording; never relied upon for balance or confirmation |

---

## 2. Data Models

### Wallet

```
wallets collection
─────────────────────────────────────────────────────────
user_id         string       References User.id
wallet_name     string       e.g. "NGN Wallet"
currency_code   string       e.g. "NGN"
balance         number       Balance in KOBO (smallest unit) — cache only
account_id      string?      Optional link to Account
created_at      Date
updated_at      Date
```

One wallet per currency per user. All balance reads/writes go through `walletModel`.
The `balance` field is a cache of the SafeHaven `accountBalance`; the live SafeHaven
value always takes precedence on the dashboard.

### Transaction

```
transactions collection
─────────────────────────────────────────────────────────
user_id           string        Owner of this transaction record
amount            number        In KOBO
fee               number        In KOBO (0 for most transfers currently)
balance           number?       Wallet balance AFTER this transaction settled (kobo)
currency_code     string        e.g. "NGN"
description       string?       Human-readable narration
reference         string        Unique. BPT-DR-<ulid> for outbound; BPT-CR-<ulid> for credits
type              TransactionType
mode              TransactionMode   DEBIT | CREDIT
status            TransactionStatus pending | processing | completed | failed
transaction_status string?      Mirror of status (kept in sync by pre-save hook)
meta              object        Type-specific metadata (see below)
idempotency_key   string?       Unique key to prevent duplicate processing
recipient_id      string?       Present on book-transfer DEBIT (recipient's ID) and CREDIT (sender's ID)
created_at        Date
updated_at        Date
```

`balance` is `null` on PENDING/PROCESSING records — it is only written when the debit/credit
executes, so it always reflects the actual post-transaction state.

### Account

```
accounts collection
─────────────────────────────────────────────────────────
user_id           string        References User.id
account_number    string        SafeHaven virtual account number (user's receiving address)
safehaven_id      string?       SafeHaven internal _id for the subaccount
provider          string        "safeheaven"
name              string        Account holder name
```

Each user has exactly one account record created during registration.

---

## 3. Balance Units (Kobo vs Naira)

All monetary values in `wallets` and `transactions` are stored in **kobo** (1 NGN = 100 kobo).
API inputs and outputs use **Naira**. SafeHaven's `accountBalance` is in **Naira**.

```
User sends:   amount = 500  (Naira, from request body)
Stored as:    500 * 100 = 50,000 kobo

SafeHaven accountBalance: 5000  (Naira)
Displayed as: ₦5,000
Synced to wallet as: 5000 * 100 = 500,000 kobo
```

`meta.amount_naira` intentionally stores the Naira value for notifications and display.

---

## 4. Transaction Types & Modes

### Types

| Type | Description |
|---|---|
| `bank-transfer` | NIP outbound debit OR inbound deposit via webhook |
| `book-transfer` | BridgePay-to-BridgePay transfer (intra-bank NIP under the hood) |
| `charge` | Platform fee / service charge |
| `card` | Card-related transaction |
| `account` | Account-level event |
| `payment-request` | Payment request flow |
| `refund` | Refund transaction |

### Modes

| Mode | Description |
|---|---|
| `DEBIT` | Money leaving the user's wallet |
| `CREDIT` | Money entering the user's wallet |

### Transaction records per flow

| Flow | Records created |
|---|---|
| Deposit (inbound) | 1 CREDIT record for the receiving user |
| Book transfer | 1 DEBIT record (sender) + 1 CREDIT record (recipient) |
| NIP transfer | 1 DEBIT record (sender only) |

---

## 5. Deposit Flow (Inbound)

When someone sends money to a BridgePay user's virtual account number, SafeHaven credits that
subaccount and fires a webhook. The webhook is processed if it arrives, but the user's balance
is always corrected on the next dashboard load regardless.

```
External Bank                SafeHaven                  BridgePay
─────────────                ─────────                  ─────────
    │                            │                          │
    │── NIP transfer ───────────►│                          │
    │   to user's account number │                          │
    │                            │── POST /webhooks ───────►│  (if webhook arrives)
    │                            │   type: "transfer"       │
    │                            │   data.type: "Inwards"   │
    │                            │   OR eventType:          │
    │                            │   "account.credit" /     │
    │                            │   "virtualAccount.       │
    │                            │    transfer"             │
    │                            │                          │
    │                            │                   [1] Validate payload
    │                            │                       status == "Completed"
    │                            │                       isReversed == false
    │                            │                       responseCode == "00"
    │                            │                       amount > 0
    │                            │                          │
    │                            │                   [2] Find Account
    │                            │                       by safehaven_id
    │                            │                       OR creditAccountNumber
    │                            │                          │
    │                            │                   [3] Claim idempotency slot
    │                            │                       Create PENDING CREDIT tx
    │                            │                       (11000 on dup → skip)
    │                            │                          │
    │                            │                   [4] Credit wallet
    │                            │                       $inc balance += kobo
    │                            │                          │
    │                            │                   [5] Mark tx COMPLETED
    │                            │                       balance = post-credit
    │                            │                          │
    │                            │                   [6] Send notification
    │                            │◄──────── 200 OK ─────────│

    (if webhook was missed or blocked)

User loads dashboard                               BridgePay
─────────────────                                  ─────────
    │                                                  │
    │── GET /users/dashboard ─────────────────────────►│
    │                                                  │── GET /accounts/{safehaven_id}
    │                                                  │◄── accountBalance: 5000 (Naira)
    │                                                  │
    │                                          [1] Display live accountBalance
    │                                          [2] If accountBalance > wallet.balance
    │                                              silently sync: $set { balance: kobo }
    │                                              (fire-and-forget, non-blocking)
    │◄── 200 { naira_balance: 5000 } ──────────────────│
```

The silent upward sync on dashboard load ensures that even if a webhook was blocked by
Cloudflare or missed for any reason, the user sees (and can spend) their correct balance
on the next dashboard visit. The wallet is never synced downward by this path — debits are
always applied atomically at transfer time.

---

## 6. Book Transfer Flow (BridgePay → BridgePay)

A book transfer moves money between two BridgePay users. It looks internal but executes as a
SafeHaven intra-bank NIP transfer between the sender's and recipient's subaccounts.
**Recipient is resolved by email or @username only — not by account number.**
The transfer is fully synchronous — marked COMPLETED as soon as SafeHaven accepts.

```
Client                        BridgePay API              SafeHaven
──────                        ─────────────              ─────────

── POST /transfers/resolve ──────────────────────────────────────────►
│  { identifier: "john@example.com" }
│                             [1] Find user by email or username
│                             [2] Fetch recipient's Account record
│◄── 200 { user_id, name, username, account_number,
│          bank_name: "BridgePay", session_id: null } ───────────────

── POST /transfers/initiate ──────────────────────────────────────────►
│  { identifier: "john@example.com", amount: 500 }
│  X-Idempotency-Key: <uuid>
│                             [1] Find recipient by email/username
│                             [2] Guard: cannot transfer to self
│                             [3] Guard: recipient must have a subaccount
│                             [4] Check sender wallet balance >= amount
│                             [5] Create PENDING DEBIT transaction
│                                 type: book-transfer
│                                 reference: BPT-DR-<ulid>
│                                 status: pending, balance: null
│◄── 201 { _id, reference, status: "pending", _links.confirm } ───────

── POST /transfers/confirm?transaction_id=... ────────────────────────►
│  { pin: "1234" }
│                             [1] Atomic PENDING → PROCESSING lock
│                                 (findOneAndUpdate — DB-level exclusive lock)
│                             [2] Verify PIN (bcrypt)
│                                 → PIN fail: release lock back to PENDING
│                             [3] Atomic debit sender wallet
│                                 (findOneAndUpdate with $gte guard)
│                             [4] Name enquiry on recipient's
│                                 SafeHaven subaccount ──────────────►
│                                                       ◄── sessionId
│                             [5] SafeHaven intra-bank NIP ──────────►
│                                 debitAccountNumber: sender's subaccount
│                                 beneficiaryAccountNumber: recipient's subaccount
│                                 beneficiaryBankCode: SAFEHAVEN_BANK_CODE
│                                 paymentReference: BPT-DR-<ulid>
│                                                       ◄── { status: "Completed"|"Pending" }
│                             [6] If SafeHaven fails → rollback sender wallet → FAILED
│                             [7] Atomic credit recipient wallet
│                             [8] Update sender tx: COMPLETED
│                                 balance = post-debit kobo
│                             [9] Create recipient CREDIT tx (pre-created)
│                                 reference: BPT-CR-<ulid>
│                                 type: book-transfer, status: COMPLETED
│                            [10] Notify sender + recipient
│◄── 200 { status: "completed", balance: <post-debit kobo> } ─────────
```

### What SafeHaven does after confirm

SafeHaven processes the intra-bank NIP and fires two webhook events:

```
account.debit  (paymentReference = BPT-DR-<ulid>)
  → debit handler finds the COMPLETED DEBIT tx → no-op ✓

account.credit (paymentReference = BPT-DR-<ulid>)
  → credit handler derives reference BPT-CR-<ulid>
  → tries to create transaction → 11000 duplicate key → skips ✓
  → wallet NOT double-credited ✓
```

Both webhooks are idempotent no-ops because the synchronous confirm path already created
and completed all records.

### Reference format

```
Sender DEBIT:     BPT-DR-<ulid>
Recipient CREDIT: BPT-CR-<ulid>   (same ulid, prefix swapped)
```

This alignment is intentional: `toCreditRef()` in the webhook service does exactly this swap,
so pre-created credit transactions block any duplicate webhook credits.

### Ledger state after a book transfer of ₦5,000

```
Before:
  Sender internal wallet:        ₦50,000
  Sender SafeHaven subaccount:   ₦50,000
  Recipient internal wallet:     ₦10,000
  Recipient SafeHaven subaccount:₦10,000

After:
  Sender internal wallet:        ₦45,000  ← atomic debit
  Sender SafeHaven subaccount:   ₦45,000  ← SafeHaven NIP debit
  Recipient internal wallet:     ₦15,000  ← atomic credit
  Recipient SafeHaven subaccount:₦15,000  ← SafeHaven NIP credit
```

All four values stay in sync. SafeHaven remains the custodian of actual funds.

---

## 7. NIP Transfer Flow (BridgePay → External Bank)

An NIP transfer sends money from a user's BridgePay wallet to an external Nigerian bank account.
The sender's own SafeHaven subaccount is debited — not a pooled master account.
The transfer is fully synchronous — marked COMPLETED as soon as SafeHaven accepts (regardless
of whether SafeHaven's own internal status is "Completed" or "Pending").

```
Client                        BridgePay API              SafeHaven
──────                        ─────────────              ─────────

── POST /transfers/resolve ───────────────────────────────────────────►
│  { identifier: "5017092659", bank_code: "000013" }
│                             [1] nameEnquiry ───────────────────────►
│                             [2] getBanks (parallel) ───────────────►
│                                                       ◄── accountName + sessionId
│                                                       ◄── bank list
│◄── 200 { name: "JOHN DOE", bank_name: "Access Bank",
│          bank_code: "000013", session_id: "...",
│          account_number: "5017092659", user_id: null } ─────────────

── POST /transfers/initiate ──────────────────────────────────────────►
│  { identifier: "5017092659", bank_code: "000013",
│    session_id: "...", amount: 5000, remark: "Support" }
│  X-Idempotency-Key: <uuid>
│                             [1] Validate session_id present
│                             [2] Check sender wallet balance >= amount
│                             [3] Create PENDING DEBIT transaction
│                                 type: bank-transfer
│                                 reference: BPT-DR-<ulid>
│                                 status: pending, balance: null
│◄── 201 { _id, reference, status: "pending", _links.confirm } ───────

── POST /transfers/confirm?transaction_id=... ────────────────────────►
│  { pin: "1234" }
│                             [1] Atomic PENDING → PROCESSING lock
│                             [2] Verify PIN (bcrypt)
│                                 → PIN fail: release lock back to PENDING
│                             [3] Atomic debit sender wallet
│                             [4] Look up sender's SafeHaven subaccount
│                             [5] Pre-check SafeHaven subaccount balance
│                                 (safety net for wallet/SafeHaven divergence)
│                             [6] Fresh nameEnquiry ────────────────────►
│                                 (session_id from initiate may have expired)
│                                                       ◄── fresh sessionId
│                             [7] Call SafeHaven transfer ────────────►
│                                 debitAccountNumber: sender's subaccount
│                                 beneficiaryAccountNumber: meta.recipient_account_number
│                                 beneficiaryBankCode: meta.bank_code
│                                 nameEnquiryReference: fresh sessionId
│                                 paymentReference: BPT-DR-<ulid>
│                                                       ◄── { status: "Completed"|"Pending"|"Failed" }
│                             [8a] Failed  → rollback wallet → FAILED tx → throw
│                             [8b] Accepted (Completed or Pending)
│                                  → mark COMPLETED immediately
│                                  → notification sent
│◄── 200 { status: "completed", balance: <post-debit kobo> } ──────────
```

### Webhook arrival after NIP transfer

```
account.debit (paymentReference = BPT-DR-<ulid>)
  → debit handler finds existing DEBIT tx by reference
  → Status is COMPLETED → no-op ✓
```

The webhook is not relied upon to confirm or complete the transfer. It arrives and is silently
discarded as a no-op.

### Meta stored on outbound NIP transactions

```json
{
  "amount_naira": 5000,
  "recipient_account_number": "5017092659",
  "bank_code": "000013",
  "bank_name": "Access Bank",
  "session_id": "999240260504...",
  "recipient_name": "JOHN DOE",
  "provider_reference": "SH-REF-...",
  "provider_status": "Completed",
  "provider_message": "Transfer Successful"
}
```

`provider_status` reflects what SafeHaven returned at the time of the call. The BridgePay
transaction status is always `completed` regardless of this value.

---

## 8. Rollback & Error Handling

### Book transfer rollback

```
Step A  Atomic debit sender     ← if balance insufficient → throw (nothing to undo)
Step B  SafeHaven NIP call      ← if fails → re-credit sender → FAILED tx → throw
Step C  Atomic credit recipient ← if wallet missing (critical) → log + flag reconciliation_needed
Step D  Update sender tx
Step E  Create recipient credit tx
```

If SafeHaven accepts the transfer but the recipient wallet is missing (extremely abnormal),
the sender's debit is NOT rolled back (money is already in motion on SafeHaven). The transaction
is marked `reconciliation_needed: true` in meta for manual review.

### NIP transfer rollback

```
try {
  [A] Atomic debit sender wallet
  [B] Look up sender's subaccount
  [C] Pre-check SafeHaven balance
  [D] Fresh nameEnquiry
  [E] Call SafeHaven
      If status "Failed" → throw
} catch {
  → Re-credit sender wallet
  → FAILED tx + error in meta
  → "Transfer Failed" notification
  → Re-throw to client
}
```

### Status state machine

```
           ┌─────────┐
  created  │         │
  ─────────► PENDING │
           │         │
           └────┬────┘
                │ confirmTransfer atomic lock
                ▼
          ┌────────────┐
          │ PROCESSING │  ← DB lock held; no duplicate confirm can win
          └─────┬──────┘
                │
        ┌───────┴────────┐
        ▼                ▼
  ┌──────────┐    ┌──────────┐
  │COMPLETED │    │  FAILED  │
  └──────────┘    └──────────┘

PENDING    → PROCESSING   Atomic findOneAndUpdate in confirmTransfer (exclusive lock)
PROCESSING → COMPLETED    SafeHaven accepts transfer (synchronous, both NIP and Book)
PROCESSING → FAILED       SafeHaven returns "Failed" or throws; wallet is re-credited
PROCESSING → PENDING      PIN verification failed; lock released so user can retry
```

---

## 9. Idempotency

### Initiate endpoint

The controller reads `X-Idempotency-Key` from the request header and passes it to
`initiateTransfer`. The key is hashed (SHA-256) and stored on the transaction. A duplicate
key returns the existing transaction without creating a new one.

### Confirm endpoint

If the transaction is already `completed` when `confirmTransfer` is called, the existing
completed record is returned immediately without re-executing anything.

The atomic PENDING→PROCESSING lock ensures that concurrent confirm calls cannot both
proceed: only one wins the `findOneAndUpdate`, the other finds no PENDING row and
either gets the idempotent COMPLETED response or a 409 PROCESSING conflict.

### Inbound webhook (credit)

The webhook service creates the transaction record first (PENDING). The `reference` and
`idempotency_key` fields have unique DB constraints. A duplicate webhook fires a `11000` error
→ the handler logs and returns without crediting the wallet again.

### Outbound webhook (debit)

The debit webhook handler matches `paymentReference` to an existing DEBIT transaction.
If found and COMPLETED (the normal case since transfers are now always synchronously
completed), it is a no-op. If found and PENDING/PROCESSING, it is confirmed (legacy path).
If not found, it is treated as an external/unknown debit.

---

## 10. Notifications

| Event | Recipient | Title |
|---|---|---|
| Deposit received | Account owner | "Wallet Credited" |
| Book transfer sent | Sender | "Transfer Successful" |
| Book transfer received | Recipient | "Funds Received" |
| NIP transfer completed | Sender | "Transfer Successful" |
| NIP transfer failed | Sender | "Transfer Failed" |

---

## 11. SafeHaven Webhook Events

BridgePay handles webhook events from SafeHaven but does **not rely on them** for balance
correctness or transfer confirmation. They provide bonus idempotent recording and are
processed gracefully when they arrive.

### Event formats

SafeHaven sends different event shapes in sandbox vs production:

| Environment | Credit event | Debit event |
|---|---|---|
| Sandbox | `eventType: "account.credit"` or `type: "virtualAccount.transfer"` | `eventType: "account.debit"` |
| Production | `type: "transfer"` + `data.type: "Inwards"` | `type: "transfer"` + `data.type: "Outwards"` |

The webhook handler detects both formats:
```
isCreditEvent = eventType === 'account.credit'
             || type === 'virtualAccount.transfer'
             || (type === 'transfer' && data.type?.toLowerCase() === 'inwards')

isDebitEvent  = eventType === 'account.debit'
             || (type === 'transfer' && data.type?.toLowerCase() === 'outwards')
```

### Webhook handler actions

| Event | Handler action |
|---|---|
| Credit (inbound deposit) | Credit internal wallet + create CREDIT tx (idempotent) |
| Debit (outbound NIP) | Find tx by reference; if COMPLETED → no-op; if PENDING/PROCESSING → confirm |

### Shared validation guards (all webhook types)

```
data.status        == "Completed"   (case-insensitive)
data.isReversed    != true
data.responseCode  == "00"  OR  null/undefined  (virtualAccount.transfer omits it)
data.amount        >  0
```

### Debit webhook routing logic

```
account.debit webhook arrives
  │
  ├── Find Account by safehaven_id or debitAccountNumber
  │     └── Not found → log warn → return (not our account)
  │
  ├── paymentReference matches existing DEBIT tx?
  │     ├── Yes, COMPLETED   → no-op (normal case — transfer was synchronously completed)
  │     ├── Yes, PROCESSING  → mark COMPLETED (belt-and-suspenders confirmation)
  │     ├── Yes, PENDING     → mark COMPLETED (legacy path, should not occur)
  │     └── No               → external debit → debit internal wallet + create DEBIT tx
  │
  └── 200 OK always returned to SafeHaven
```

### Webhook endpoint

Webhooks must be sent to the **unproxied** subdomain to bypass Cloudflare bot protection:

```
https://webhook.bridgepay.com.ng/api/v1/webhooks/safehaven
```

`webhook.bridgepay.com.ng` has Cloudflare proxy disabled (grey cloud). The main
`api.bridgepay.com.ng` domain remains proxied (orange cloud) for all other traffic.

---

## Appendix: API Endpoint Summary

| Step | Method | Path | Auth | Purpose |
|---|---|---|---|---|
| 0 | GET | `/transfers/banks` | JWT | Get list of supported banks |
| 1 | POST | `/transfers/resolve` | JWT | Resolve recipient (name enquiry or user lookup) |
| 2 | POST | `/transfers/initiate` | JWT + Idempotency-Key | Create pending transaction |
| 3 | POST | `/transfers/confirm` | JWT | Execute transfer with PIN |
| — | POST | `/webhooks/safehaven` | None (public) | Receive SafeHaven events |

### Initiate request body reference

```json
{
  "identifier":     "john@example.com",  // email or @username for book; account number for NIP
  "bank_code":      "000013",            // omit for book transfer
  "session_id":     "99924026...",       // required for NIP — from resolve response
  "amount":         5000,               // in Naira
  "remark":         "Support",          // optional narration
  "recipient_name": "JOHN DOE"          // optional for NIP — auto-fetched if omitted
}
```
