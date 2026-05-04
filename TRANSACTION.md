# BridgePay Transaction System

This document covers the complete lifecycle of money movement in BridgePay — from deposits through
webhooks to internal book transfers and outbound NIP transfers. Read this before touching anything
in `src/app/transfers/`, `src/app/webhooks/`, or `src/app/transactions/`.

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
11. [SafeHaven Sandbox Limitations](#11-safehaven-sandbox-limitations)

---

## 1. Architecture Overview

BridgePay uses a **dual-ledger architecture**: every user has an internal BridgePay wallet (the
source of truth for their balance) and a SafeHaven virtual sub-account (their external-facing
account number for receiving NIP deposits).

```
┌─────────────────────────────────────────────────────────────────────┐
│                         BRIDGEPAY SYSTEM                            │
│                                                                     │
│  ┌──────────────┐        ┌──────────────┐        ┌──────────────┐  │
│  │   User A     │        │   User B     │        │   User C     │  │
│  │  Wallet      │        │  Wallet      │        │  Wallet      │  │
│  │  ₦50,000     │        │  ₦20,000     │        │  ₦10,000     │  │
│  └──────────────┘        └──────────────┘        └──────────────┘  │
│         ▲                                                           │
│         │ Credited via webhook                                      │
│         │                                                           │
└─────────┼───────────────────────────────────────────────────────── ┘
          │
┌─────────┼───────────────────────────────────────────────────────── ┐
│         │              SAFEHAVEN                                    │
│  ┌──────┴───────┐                                                   │
│  │  POOLED /    │  ◄── All NIP outbound transfers debit here        │
│  │  MASTER      │  ◄── All NIP inbound deposits credit here         │
│  │  ACCOUNT     │                                                   │
│  │  0112686367  │                                                   │
│  └──────────────┘                                                   │
│                                                                     │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────┐             │
│  │ Sub-Account  │  │ Sub-Account  │  │ Sub-Account  │             │
│  │ User A       │  │ User B       │  │ User C       │             │
│  │ (receiving   │  │ (receiving   │  │ (receiving   │             │
│  │  address     │  │  address     │  │  address     │             │
│  │  only)       │  │  only)       │  │  only)       │             │
│  └──────────────┘  └──────────────┘  └──────────────┘             │
└─────────────────────────────────────────────────────────────────────┘
```

**Key rules:**

| Concern | Where it lives |
|---|---|
| User balance | BridgePay `wallets` collection (in kobo) |
| User receiving address | SafeHaven sub-account number |
| Float for outbound NIP | SafeHaven pooled master account (`SAFEHAVEN_DEBIT_ACCOUNT`) |
| Book transfer settlement | Internal ledger only — SafeHaven is never called |
| Inbound deposit settlement | SafeHaven webhook → BridgePay wallet credit |

---

## 2. Data Models

### Wallet

```
wallets collection
─────────────────────────────────────────────────────────
id              ULID         Application-level unique ID
user_id         string       References User.id
wallet_name     string       e.g. "NGN Wallet"
currency_code   string       e.g. "NGN"
balance         number       Balance in KOBO (smallest unit)
account_id      string?      Optional link to Account
created_at      Date
updated_at      Date
```

One wallet per currency per user. All balance reads/writes go through `walletModel`.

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
reference         string        Unique. Format: BPT-{ULID} for outbound; provider ref for inbound
type              TransactionType
mode              TransactionMode   DEBIT | CREDIT
status            TransactionStatus pending | completed | failed
transaction_status string?      Mirror of status (kept in sync by pre-save hook)
meta              object        Type-specific metadata (see below)
idempotency_key   string?       Unique key to prevent duplicate processing
recipient_id      string?       Present on book-transfer DEBIT records (the other user's ID)
created_at        Date
updated_at        Date
```

`balance` is `null` on PENDING records — it only gets written at the moment the debit/credit
executes, so it always reflects the actual post-transaction state.

### Account

```
accounts collection
─────────────────────────────────────────────────────────
user_id           string        References User.id
account_number    string        SafeHaven virtual account number (user's receiving address)
safehaven_id      string?       SafeHaven internal _id for the sub-account
provider          string        "safeheaven"
name              string        Account holder name
number            string        Legacy alias for account_number
```

Each user has exactly one account record created during registration.

---

## 3. Balance Units (Kobo vs Naira)

All monetary values in the `wallets` and `transactions` collections are stored in **kobo**
(1 NGN = 100 kobo). API inputs and outputs use **Naira**.

```
User sends:   amount = 500  (Naira, from request body)
Stored as:    500 * 100 = 50,000 kobo

SafeHaven sends webhook:  amount = 5000  (Naira, from SafeHaven)
Stored as:    5000 * 100 = 500,000 kobo

Response to client:  balance = 99,988,500,000 kobo
                             = 999,885 NGN
```

The only exception: `meta.amount_naira` intentionally stores the Naira value for display purposes
in notifications and transaction history.

---

## 4. Transaction Types & Modes

### Types

| Type | Description |
|---|---|
| `bank-transfer` | NIP outbound debit OR inbound deposit via webhook |
| `book-transfer` | Internal BridgePay-to-BridgePay transfer |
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

### Transaction record count per flow

| Flow | Records created |
|---|---|
| Deposit (inbound) | 1 CREDIT record for the receiving user |
| Book transfer | 1 DEBIT record (sender) + 1 CREDIT record (recipient) |
| NIP transfer | 1 DEBIT record (sender only, no recipient record) |

---

## 5. Deposit Flow (Inbound)

When someone sends money to a BridgePay user's account number, SafeHaven fires a webhook.

```
External Bank                SafeHaven                 BridgePay
─────────────                ─────────                 ─────────
    │                            │                         │
    │── NIP transfer ──────────► │                         │
    │   to user's account number │                         │
    │                            │                         │
    │                            │── POST /webhooks ──────►│
    │                            │   safehaven             │
    │                            │   eventType:            │
    │                            │   "account.credit" OR   │
    │                            │   "virtualAccount.      │
    │                            │    transfer"            │
    │                            │                         │
    │                            │                  [1] Validate payload
    │                            │                      - status == "Completed"
    │                            │                      - isReversed == false
    │                            │                      - responseCode == "00"
    │                            │                      - amount > 0
    │                            │                         │
    │                            │                  [2] Idempotency check
    │                            │                      paymentReference /
    │                            │                      sessionId / _id
    │                            │                         │
    │                            │                  [3] Find Account
    │                            │                      by safehaven_id
    │                            │                      OR creditAccountNumber
    │                            │                         │
    │                            │                  [4] Find NGN Wallet
    │                            │                      by account.user_id
    │                            │                         │
    │                            │                  [5] Credit wallet
    │                            │                      $inc balance += kobo
    │                            │                         │
    │                            │                  [6] Create CREDIT transaction
    │                            │                      type: bank-transfer
    │                            │                      mode: CREDIT
    │                            │                      status: completed
    │                            │                         │
    │                            │                  [7] Send notification
    │                            │                      "Wallet Credited"
    │                            │◄────────── 200 OK ──────│
```

### Webhook validation rules (all must pass)

```
data.status        == "Completed"   (case-insensitive)
data.isReversed    != true
data.responseCode  == "00"  OR  null/undefined  (virtualAccount.transfer omits it)
data.amount        >  0
```

If any check fails, the webhook is silently acknowledged (200 OK returned) but no wallet credit
occurs. This prevents SafeHaven from retrying indefinitely.

### Meta stored on the inbound transaction

```json
{
  "provider": "safehaven",
  "safehaven_tx_id": "...",
  "credit_account_number": "5010874142",
  "debit_account_name": "JOHN DOE",
  "debit_account_number": "0123456789",
  "session_id": "...",
  "amount_naira": 5000,
  "fees_naira": 0,
  "event_type": "account.credit"
}
```

---

## 6. Book Transfer Flow (BridgePay → BridgePay)

A book transfer moves money between two BridgePay users entirely within the internal ledger.
**SafeHaven is never called.** No money moves at the banking layer.

```
Client                       BridgePay API
──────                       ─────────────

  ── POST /transfers/resolve ──────────────────────────────────────────►
  │  { identifier: "john@example.com" }
  │                                    [1] Find user by email/username/account_number
  │                                    [2] Fetch their Account record
  │◄── 200 { user_id, name, username, account_number, bank_name: "BridgePay" } ──

  ── POST /transfers/initiate ─────────────────────────────────────────►
  │  { identifier: "john@example.com", amount: 500 }
  │  X-Idempotency-Key: <uuid>
  │                                    [1] Find recipient user
  │                                    [2] Guard: cannot transfer to self
  │                                    [3] Check sender wallet balance >= amount
  │                                    [4] Create PENDING DEBIT transaction
  │                                        type: book-transfer
  │                                        mode: DEBIT
  │                                        status: pending
  │                                        balance: null  ← not yet settled
  │◄── 201 { _id, reference, status: "pending", _links.confirm } ──────

  ── POST /transfers/confirm?transaction_id=... ───────────────────────►
  │  { pin: "1234" }
  │                                    [1] Load PENDING transaction
  │                                    [2] Guard: status must be "pending"
  │                                    [3] Verify PIN (bcrypt compare)
  │                                    [4] Atomic wallet debit (sender)
  │                                        findOneAndUpdate with $gte guard
  │                                        → fails if balance dropped since initiate
  │                                    [5] Credit recipient wallet
  │                                    [6] If credit fails → rollback sender debit
  │                                    [7] Update sender tx: status=completed, balance=<post-debit>
  │                                    [8] Create recipient CREDIT transaction
  │                                        type: book-transfer
  │                                        mode: CREDIT
  │                                        reference: <original>-CR
  │                                        status: completed
  │                                        balance: <post-credit>
  │                                    [9] Notify sender + recipient
  │◄── 200 { status: "completed", balance: <post-debit kobo> } ─────────
```

### Ledger state after a book transfer

```
Before:
  Sender wallet:    ₦50,000  (5,000,000 kobo)
  Recipient wallet: ₦10,000  (1,000,000 kobo)
  SafeHaven master: ₦60,000  (unchanged)

Transfer: ₦5,000 from Sender → Recipient

After:
  Sender wallet:    ₦45,000  (4,500,000 kobo)   ← debited
  Recipient wallet: ₦15,000  (1,500,000 kobo)   ← credited
  SafeHaven master: ₦60,000  (UNCHANGED)         ← SafeHaven never touched
```

The physical money never moves. SafeHaven continues to hold the float. Only the internal ledger
is updated. This is intentional and correct — SafeHaven is acting as the custodian of all
BridgePay user funds collectively.

### Transaction records created

```
transactions collection after a book transfer of ₦5,000:

Record 1 — Sender DEBIT
  user_id:    "sender-ulid"
  amount:     500000   (kobo)
  mode:       DEBIT
  type:       book-transfer
  status:     completed
  balance:    4500000  (sender's wallet balance after debit)
  reference:  "BPT-01XYZ..."
  recipient_id: "recipient-ulid"
  meta: {
    amount_naira: 5000,
    recipient_name: "Jane Doe",
    recipient_username: "@janedoe",
    recipient_account_number: "0987654321"
  }

Record 2 — Recipient CREDIT
  user_id:    "recipient-ulid"
  amount:     500000   (kobo)
  mode:       CREDIT
  type:       book-transfer
  status:     completed
  balance:    1500000  (recipient's wallet balance after credit)
  reference:  "BPT-01XYZ...-CR"
  recipient_id: "sender-ulid"  ← stores sender's ID on the credit record
  meta: {
    sender_id: "sender-ulid",
    sender_name: "John Smith",
    amount_naira: 5000,
    original_reference: "BPT-01XYZ..."
  }
```

---

## 7. NIP Transfer Flow (BridgePay → External Bank)

A NIP transfer sends money from a BridgePay user's wallet to an external Nigerian bank account.
BridgePay debits the internal wallet, then calls SafeHaven to debit the **pooled master account**
and execute the bank transfer.

```
Client                       BridgePay API              SafeHaven
──────                       ─────────────              ─────────

  ── POST /transfers/resolve ──────────────────────────────────────►
  │  { identifier: "5010874142", bank_code: "999240" }
  │                                    [1] nameEnquiry (SafeHaven) ─────►
  │                                    [2] getBanks (SafeHaven) ─────────►
  │                                        (runs in parallel)
  │                                                              ◄── account name
  │                                                              ◄── bank list
  │                                    [3] Look up bank name by code
  │◄── 200 {
  │         name: "JOHN DOE",
  │         bank_name: "SafeHaven MFB",    ← real bank name
  │         bank_code: "999240",
  │         session_id: "99924026...",     ← from SafeHaven nameEnquiry
  │         account_number: "5010874142",
  │         user_id: null,                ← always null for external
  │         username: null                ← always null for external
  │        } ────────────────────────────────────────────────────────

  ── POST /transfers/initiate ─────────────────────────────────────►
  │  {
  │    identifier: "5010874142",
  │    bank_code: "999240",
  │    session_id: "99924026...",
  │    amount: 5000,
  │    remark: "Support",
  │    recipient_name: "JOHN DOE"   ← optional: if omitted, re-fetched below
  │  }
  │  X-Idempotency-Key: <uuid>
  │                                    [1] Validate session_id present
  │                                    [2] If recipient_name missing → nameEnquiry ──►
  │                                    [3] Check sender wallet balance >= amount
  │                                    [4] Create PENDING DEBIT transaction
  │                                        type: bank-transfer
  │                                        mode: DEBIT
  │                                        status: pending
  │                                        balance: null
  │◄── 201 { _id, reference, status: "pending", _links.confirm } ──

  ── POST /transfers/confirm?transaction_id=... ───────────────────►
  │  { pin: "1234" }
  │                                    [1] Load PENDING transaction
  │                                    [2] Guard: status must be "pending"
  │                                    [3] Verify PIN (bcrypt)
  │                                    [4] Atomic wallet debit (sender)
  │                                        findOneAndUpdate with $gte guard
  │
  │                                    [5] Call SafeHaven transfer ──────────────────►
  │                                        debitAccountNumber: SAFEHAVEN_DEBIT_ACCOUNT
  │                                        (pooled master account, NOT user's sub-account)
  │                                        nameEnquiryReference: meta.session_id
  │                                        beneficiaryAccountNumber: meta.recipient_account_number
  │                                        beneficiaryBankCode: meta.bank_code
  │                                        amount: meta.amount_naira
  │                                                             ◄── { status: "Completed"|"Pending"|"Failed" }
  │
  │                                    [6a] If status == "Failed"
  │                                         → throw → catch block runs rollback
  │
  │                                    [6b] If status == "Completed"
  │                                         → tx.status = completed
  │                                         → tx.balance = post-debit wallet balance
  │                                         → send "Transfer Successful" notification
  │
  │                                    [6c] If status == "Pending"
  │                                         → tx.status = pending
  │                                         (money is in-flight; webhook will not fire
  │                                          for outbound NIP — monitor via TQS)
  │
  │◄── 200 { status: "completed", balance: <post-debit kobo> } ────
```

### Why the pooled master account and not the user's sub-account

Each user's SafeHaven sub-account number is their **receiving address only** — it is where incoming
NIP transfers are directed so the webhook can identify which user to credit. The physical funds
from all deposits, however, consolidate into BridgePay's master account. When a user sends an
outbound NIP transfer, SafeHaven needs to know which account to debit. If we used the user's
sub-account, it would fail for any user who received their balance via a book transfer (because
book transfers only update the BridgePay ledger, never the sub-account balance). Using the
pooled master account ensures funds are always available as long as the internal ledger says so.

```
Scenario: book-transfer → NIP transfer

  1. User A deposits ₦10,000 via their account number
     SafeHaven master:  +₦10,000
     User A wallet:     +₦10,000

  2. User A sends ₦5,000 to User B (book transfer)
     User A wallet:     -₦5,000
     User B wallet:     +₦5,000
     SafeHaven master:  unchanged (still holds ₦10,000 total)

  3. User B sends ₦5,000 NIP to an external bank
     User B wallet:     -₦5,000   (BridgePay ledger)
     SafeHaven master:  -₦5,000   (actual bank debit)   ✓  Works
     User B sub-acct:   still ₦0  (irrelevant)          ✓  Correct
```

### Meta stored on the outbound NIP transaction

```json
{
  "amount_naira": 5000,
  "recipient_account_number": "5010874142",
  "bank_code": "999240",
  "session_id": "999240260504...",
  "recipient_name": "JOHN DOE",
  "provider_reference": "SH-REF-...",
  "provider_status": "Completed",
  "provider_message": "Transfer Successful"
}
```

---

## 8. Rollback & Error Handling

### Book transfer rollback

```
Step A  Debit sender          ← if this fails → InsufficientFunds (nothing to undo)
Step B  Credit recipient      ← if this fails → re-credit sender automatically
Step C  Save transaction
Step D  Create credit record
```

If the recipient wallet is not found after the sender has already been debited, the service
immediately re-credits the sender before throwing. The sender's DEBIT transaction record is
left as `pending` (it was not yet saved as completed) but is effectively orphaned — the wallet
has been made whole.

### NIP transfer rollback (catch block)

```
try {
  [A] Debit sender wallet
  [B] Call SafeHaven
      If SafeHaven returns status "Failed" → throw (triggers catch)
  [C] Update transaction
} catch (error) {
  → Re-credit sender wallet ($inc +amount)
  → Set transaction status = "failed"
  → Store error message in meta
  → Send "Transfer Failed" notification
  → Re-throw (returns error to client)
}
```

The catch block handles both SafeHaven API exceptions (HTTP errors) and explicit `Failed`
status responses from SafeHaven. In both cases the sender's wallet is guaranteed to be
re-credited before the error is surfaced to the client.

### Status state machine

```
           ┌─────────┐
  created  │         │
  ─────────► PENDING │
           │         │
           └────┬────┘
                │
        ┌───────┴────────┐
        ▼                ▼
  ┌──────────┐    ┌──────────┐
  │COMPLETED │    │  FAILED  │
  └──────────┘    └──────────┘

PENDING  → COMPLETED   NIP: SafeHaven returns "Completed"
                        Book: wallet operations succeed
PENDING  → FAILED      NIP: SafeHaven returns "Failed" or throws
                        Book: recipient wallet not found (rare)
PENDING  → PENDING     NIP: SafeHaven returns "Pending" (in-flight)
```

---

## 9. Idempotency

### Initiate endpoint

The controller reads `X-Idempotency-Key` from the request header and passes it to
`initiateTransfer`. If a transaction with that `idempotency_key` already exists, it is returned
immediately without creating a duplicate.

### Confirm endpoint

If the transaction is already `completed` when `confirmTransfer` is called, the existing
completed record is returned immediately without re-debiting the wallet. This makes the confirm
endpoint safe to retry.

### Inbound webhook

The webhook service checks `data.paymentReference ?? data.sessionId ?? data._id` against
existing transaction `idempotency_key` values before crediting. If the key already exists in
the database, the webhook is acknowledged but no credit is applied.

---

## 10. Notifications

| Event | Recipient | Title |
|---|---|---|
| Deposit received | Account owner | "Wallet Credited" |
| Book transfer sent | Sender | "Transfer Successful" |
| Book transfer received | Recipient | "Funds Received" |
| NIP transfer completed | Sender | "Transfer Successful" |
| NIP transfer failed | Sender | "Transfer Failed" |

All notifications are enqueued via `NotificationService.enqueueNotification` and delivered
in real-time over WebSocket (`/notifications` namespace) as well as stored in the notifications
collection for the history endpoint.

---

## 11. SafeHaven Sandbox Limitations

When running against `NODE_ENV != "production"`, BridgePay points to
`SAFEHAVEN_SANDBOX_URL`. The sandbox has one known limitation relevant to transfers:

**"No sufficient funds" on outbound NIP transfers**

The pooled master account (`SAFEHAVEN_DEBIT_ACCOUNT = 0112686367` in dev) starts with no
sandbox balance. In production, real deposits continuously fund it. In sandbox you must manually
load test funds into that account via the SafeHaven sandbox dashboard before outbound NIP
transfers will succeed.

Book transfers and deposit webhooks work in sandbox without this step because they do not
depend on the master account balance.

---

## Appendix: API Endpoint Summary

| Step | Method | Path | Auth | Purpose |
|---|---|---|---|---|
| 0 | GET | `/transfers/banks` | JWT | Get list of supported banks |
| 1 | POST | `/transfers/resolve` | JWT | Name enquiry / find recipient |
| 2 | POST | `/transfers/initiate` | JWT + Idempotency-Key | Create pending transaction |
| 3 | POST | `/transfers/confirm` | JWT | Execute transfer with PIN |
| — | POST | `/webhooks/safehaven` | None (public) | Receive inbound deposits |

### Initiate request body

```json
{
  "identifier":     "5010874142",     // account number (NIP) or email/username (book)
  "bank_code":      "999240",         // omit for book transfer
  "session_id":     "99924026...",    // required for NIP — from resolve response
  "amount":         5000,             // in Naira
  "remark":         "Support",        // optional narration
  "recipient_name": "JOHN DOE"        // optional for NIP — auto-fetched if omitted
}
```

### Confirm request body

```json
{
  "pin": "1234"
}
```
