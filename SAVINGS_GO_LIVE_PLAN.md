# Savings: Go-Live Plan

_Written 10 Nov 2026. Covers the savings feature and the wallet balance model it depends on._
_Related: [SAVINGS_IMPLEMENTATION_PLAN.md](./SAVINGS_IMPLEMENTATION_PLAN.md) · [SAVINGS_TODO.md](./SAVINGS_TODO.md) · [WALLET_BALANCE_MODEL.md](./WALLET_BALANCE_MODEL.md) · [MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md](./MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md)_

## Where we are

**Built (not committed, not deployed):**

| Repo | What |
|---|---|
| `bridgepay-server` | Savings module; ledger fixes P0.1–P0.11; wallet balance model (master = SafeHaven copy, available = master − saved − held − owed); migration script. 40 test suites / 396 tests pass. |
| `bridgepay-client` | Savings menu, "Save" quick action, dashboard Savings card, `/savings`, `/savings/new`, `/savings/[id]`, savings in transactions, "Move from Flexible and send", processing state for transfers. Only checked briefly in a browser. |
| `bridgepay-mobile` | Same screens and flows as the web, plus processing state for transfers and gifts. Never run on a device. |

**Not ready to go live.** The steps below must happen in order. Each phase has an exit check; don't start the next phase until it passes.

---

## Phase 1: Approvals (blocks launch, not engineering)

Owner: founder / compliance. Can start now, in parallel with Phases 2–3.

- [ ] **SafeHaven check (recommended):** confirm the partnership agreement covers offering savings goals on their sub-accounts and the customer-facing wording ("Savings", "Goal", "Flexible", "Locked"). The early-break fee is BridgePay's own charge, like the transfer fee; it needs no SafeHaven approval, only clear terms.
- [ ] **Lawyer review** of the savings terms. The in-app terms text is a plain-language draft (`SAVINGS_TERMS_TEXT` in `src/app/savings/savings-config.ts`). When approved, update the text and change `DEFAULT_TERMS_VERSION` next to it. Later: make both editable from the admin dashboard.
- [ ] **Confirm product rules** (placeholders in `savings-config.ts`):
  - Lock lengths: 30 / 60 / 90 / 180 / 365 days, or a custom date 30 days to 5 years ahead
  - Early-break fee: 2.5% of the balance, at least ₦50 (`DEFAULT_PENALTY_BPS` in `savings-config.ts`)
  - Minimum move: ₦100; maximum 10 open goals; KYC tier 1 or above
  - Auto-save runs at 08:00 Lagos and pauses after 3 skipped runs
  - A Locked goal's countdown starts when it is created
  - Top-ups into a Locked goal are allowed until maturity
  - At maturity, money returns to the available balance automatically
- [ ] **Questions for SafeHaven:**
  - The webhook payload when money from a failed transfer is sent back (reversal)
  - Whether statement amounts are gross or net of fees, and whether statement lines carry the fee
  - Whether they ever charge sub-accounts directly (outside our transfers)
  - Whether tier balance caps apply to sub-account balances

**Exit:** lawyer sign-off on the terms (including the early-break fee), final rules and terms text agreed, SafeHaven check done.

---

## Phase 2: Finish and clean up

Owner: engineering.

- [ ] **Security (do first):** delete `bridgepay-server/test.js` (contains the production MongoDB connection string with password) and **rotate the `bridgepay_prod` database password**. Update every environment that uses it.
- [ ] **Payment requests "processing" in both apps:** a payment request SafeHaven answers "Pending" now stays held until confirmed. The web and mobile payment-request flows must show a processing state (transfers and gifts already do).
- [x] **Money-flow audit, 12 Nov 2026 (consumer side), batch 1 fixed:**
  - One lookup for every recovery job (`TransferLookupService`): by SafeHaven session id, or, when the answer was lost, via the account statement (our reference is in the narration). "No record + not on the statement after 2 h" = never sent → released. Used by transfers, fee sweeps, penalty sweeps, payment-request funding, gifts, refunds.
  - The SafeHaven client no longer re-sends `POST /transfers` after a timeout (could pay twice or make a paid transfer look failed).
  - Payment-request refunds finish on their own (`recoverRefunds`, every 5 min): completed from SafeHaven, or re-sent with a new reference once definitely not paid; flagged after 24 h, still retried.
  - Penalty sweeps in review are re-checked hourly; fee sweeps lost on send are found on the statement.
  - Debit webhooks find our reference in the narration too, and keep SafeHaven's session id.
  - Expiring unconfirmed transfers is a guarded update (can't overwrite one being confirmed); no "expired" notice for a double-tap twin.
  - The server refuses to start with NODE_ENV ≠ production against the production database.
  - Ops email now lists customer money held for a person and fee/penalty sweeps SafeHaven never settled.
- [ ] **Money-flow audit, batch 2 (not fixed yet), most serious first:**
  1. ~~Assistant commission can be paid twice~~ **fixed 12 Nov**: one claim per request (`commission_reference`), the row written before sending, settled by `recoverCommissions` (never re-sent on a guess), a refused payout retried after a wait; disputes can't start while it's in flight.
  2. ~~Cancelling while the payment is in flight~~ **fixed 12 Nov**: refused (409) until the payment is confirmed; a payment landing on a cancelled request is refunded automatically; admin cancel is guarded.
  3. ~~Debit webhook completing a PR funding~~ **fixed 12 Nov**: left to the payment-request flow (session id kept); our reference also found in the narration.
  4. Dispute *commission* now comes from the PR revenue account (same path as a normal confirm). Still open: a dispute *refund* returns the fee + VAT from the payment-request account after the fee went to revenue.
  5. ~~Reversal after completion~~ **fixed 12 Nov**: the transfer is marked REVERSED (no second "received" row), the user is told, and the BridgePay fee is flagged to operations as due back.
  6. Referral commission payout is fire-and-forget (no row, no retry); assistant withdrawals mark "Pending" as completed and a timeout as failed.
  7. Stamp duty (₦50) not in the transfer hold estimate.
  8. Book-transfer recipient can get two "received" history rows; credit rows show gross, not net of SafeHaven's ₦5–₦50 inward charge.
  9. A user can delete their account with money still in it.
  10. A webhook that errors mid-processing is lost (replay key set first); a forged debit webhook writes a row.
  11. Double tap with two idempotency keys creates two PENDING transfers (the app should reuse one key per send screen).
- [ ] **Retry job for payment-request refunds:** done in batch 1 (`recoverRefunds`). refunds are now a real SafeHaven transfer back to the user (`BPT-REF-…`). A refused or unanswered refund currently waits for a person. Add a retry + status-check job, like the fee sweeps.
- [ ] **Clean test data from production** (created while local dev pointed at the production database):
  - the "Rent" savings goal for user account 5015028761
  - the two ₦100 rows "Moved to Rent goal" / "Withdrawn from Rent goal"
  - the new wallet ledger fields filled from mock mode on that wallet (they will be reset by the migration anyway)
- [ ] **Admin dashboard screens (`bridgepay-admin`): built, not yet tried in a browser.** "Money Checks" page (sidebar → Payments) with tabs for reconciliation, held transfers, fee sweeps and unconfirmed credits; "Savings & Wallet" tab on the user page. Needed before Phase 4, when these are watched daily. Covers:
  - Reconciliation results (`GET /admin/savings/reconciliation`) and "check this user now"
  - User detail: Savings tab (`GET /admin/users/:id/savings`, resolve a stuck move) and a wallet card with "Sync with SafeHaven" (`POST /admin/users/:id/wallet/sync`)
  - Held transfers (`GET /admin/transfers/held`, resolve)
  - Fee sweeps (`GET /admin/fee-sweeps`, retry)
  - Unconfirmed credits (`GET /admin/consumer-credits`, recheck)
  - Gap: a fee sweep marked "needs a person" can only be viewed; there is no server endpoint to settle it yet.
- [ ] **Mobile decisions:**
  - Home screen uses `CompactWalletCard`, so the Savings card isn't on Home. Decide whether to add it there.
  - No live socket on mobile (`socket.io-client` not installed). Savings push notifications refresh the data instead. Decide if that's enough.
- [ ] **Local dev safety:** `bridgepay-server/.env` points at the production database. Point local dev at the sandbox database (`.env.local` has it) for all testing.
- [ ] **Commit and review:** commit server, web and mobile on feature branches; get a second engineer to review. The server change touches every money path (transfers, payment requests, gifts, credits, charges, sweeps, commissions, savings).
- [ ] **Malware check before any build:** scan config files for the Nov 2026 payload (`createRequire(import.meta.url)`, `global.o=`, long runs of spaces) in client and mobile before running `npm`/`next`/`expo`.

**Exit:** all items ticked, branches reviewed and merged to the staging branch.

---

## Phase 3: Test on staging

Environment: **sandbox SafeHaven + sandbox database only.** Never production.

Staging settings:

```
NODE_ENV=staging
SAFEHAVEN_MOCK_ENABLED=false
SAVINGS_ENABLED=true
SAVINGS_PENALTY_SWEEP_ENABLED=true
```

Test on web **and** on a real phone (Android and iOS):

- [ ] **Balance:** fund an account; the dashboard Naira Balance equals SafeHaven. Admin `POST /admin/users/:id/wallet/sync` shows master = SafeHaven.
- [ ] **Goals:** create Flexible and Locked goals (with and without first deposit and auto-save); add money; withdraw; edit; delete empty; "Withdraw all & delete".
- [ ] **Locked:** withdraw before maturity is refused; break early shows the quote and fee; shorten a lock in the DB to test maturity payout.
- [ ] **Auto-save:** runs once per period; skips when short; pauses after 3 skips.
- [ ] **PIN:** required on every money action; wrong PIN is refused.
- [ ] **Spending with savings present:** bank transfer, BridgePay transfer, payment request and gift can only use the available balance; "Move from Flexible and send" works.
- [ ] **Failure paths:** a transfer that SafeHaven fails is released (balance restored once); a transfer with no answer shows "processing" and settles later; no double refunds.
- [ ] **Credits:** a real incoming transfer shows in the balance and history; a fake webhook changes nothing.
- [ ] **Totals:** savings moves don't count in inflow/outflow, the daily transfer limit or admin volume.
- [ ] **Kill switch:** `SAVINGS_ENABLED=false` hides Save/new goals; withdraw, break and delete still work for users with money in goals.
- [ ] **Reconciliation:** run for several days; every mismatch explained.

**Exit:** every item passes on web and both phone platforms; reconciliation on staging shows no unexplained differences.

---

## Phase 4: Ship the wallet balance fix (savings still off)

This fixes the ₦941.32-vs-₦1.12 type of problem for everyone and is worth shipping on its own, before savings.

0. [x] **Done 12 Nov 2026.** 38 legacy "processing" rows settled (37 were duplicate rows from double-taps, never sent; 1 completed). Test wallet reset. Report v2: 121 users, 0 negative, 0 held, 32 down (₦28,151.64 in total: SafeHaven's ₦5–₦50 charge on incoming transfers that the old code never took off, and balance changes with no transaction behind them), 0 up. Still open: correct `BPT-DR-01M0HEX2TS7…` (failed → completed, `fix-failed-but-paid-2026-11-12.csv`); **refund ₦94.94 to 5013966442** (two payment-request refunds from 24 Jun that were only recorded, never paid).
   Original clean-up notes (found by the trial report: 121 users, 16 would go negative). None of these touch SafeHaven balances. Stop any local server pointed at the production database first: in mock mode a dashboard load fills a wallet in with mock values.
   - `scripts/legacy-held-check.ts` (read-only): the 38 transfers the old code left in "processing" (15 Aug – 5 Nov). Asks SafeHaven (status query + statement) what happened to each; writes `legacy-held-check-*.csv` with a suggested outcome. Review it; fill in `decision` where it's empty.
   - `scripts/legacy-held-settle.ts --confirm=<reviewed csv>`: dry run, then `--apply`. Changes only those transaction rows' status. No wallet change, no SafeHaven call.
   - `scripts/wallet-statement-audit.ts --report=<report csv>` (read-only): statement vs our rows for every user whose stored balance ≠ SafeHaven (e.g. 5017969815: ₦9,999.50 stored, ₦4.50 at SafeHaven; ~13 users down exactly ₦5). Every difference explained before apply.
   - `wallet-master-migration.ts --reset-initialised=6a0028e70f79db1b16d5f42c`: takes the test wallet (5015028761) that mock mode filled in back off the model, so the migration fills it from SafeHaven.
   - Commands are at the top of each script. All reports are `*.csv` (git-ignored).
1. [ ] **Report (read-only), before deploy:** run against production with live SafeHaven:
   ```
   scripts/wallet-master-migration.ts --report
   ```
   It writes a CSV per user: old wallet balance, SafeHaven balance, savings, holds, fees owed, new available, difference. It changes nothing.
2. [ ] **Review the report.** List every user whose balance will go **down**. Brief support with the list and a short explanation for customers.
3. [ ] **Deploy** server, web and mobile with:
   ```
   SAVINGS_ENABLED=false
   SAVINGS_PENALTY_SWEEP_ENABLED=false
   ```
   Ship mobile over the air; older app versions keep working (they just don't see savings).
4. [ ] **Apply straight after deploy** (never while old code is still running):
   ```
   scripts/wallet-master-migration.ts --apply --confirm=<reviewed-report.csv> --i-know-this-is-production
   ```
   Users whose balance changed since the report are skipped; re-run the report for them.
5. [ ] **Watch for one week:** daily reconciliation, ops alert emails (negative wallets, unconfirmed credits, transfers in review), support tickets about balances. Fix every mismatch.

**Exit:** one week of reconciliation with every difference explained and fixed.

Note: a wallet that wasn't in the applied report corrects itself to SafeHaven on its first sync (dashboard load or transfer). That is intended ("always in sync"), which is why the report must be reviewed before deploy.

---

## Phase 5: Savings beta

1. [ ] Set `SAVINGS_ALLOWLIST` to staff user ids, then `SAVINGS_ENABLED=true`. Staff use it for real for a few days.
2. [ ] Add about 50 beta users to the allowlist.
3. [ ] Check reconciliation every day; keep ops alerts on.
4. [x] ~~Turn the penalty sweep on~~: not needed. Since 14 Nov 2026 there is no early-break fee (savings earns no interest); a Locked goal allows one early withdrawal of up to 50% instead. Keep `SAVINGS_PENALTY_SWEEP_ENABLED=false`; it stays for a possible future fee.
5. [ ] Test the kill switch once in production (off, then on) and confirm withdrawals keep working while off.

**Exit:** two weeks with no unexplained reconciliation differences and no money-related support issues.

## Phase 6: General release

- [ ] Empty `SAVINGS_ALLOWLIST` (everyone) with `SAVINGS_ENABLED=true`.
- [ ] Announce; monitor reconciliation and support daily for the first two weeks.

---

## Environment variables

Only three new variables. Local dev values are at the bottom of `bridgepay-server/.env`.

| Variable | Production value | What it does |
|---|---|---|
| `SAVINGS_ENABLED` | `false` until Phase 5 | Kill switch: off blocks new goals, deposits, auto-save on. Money out always works. |
| `SAVINGS_ALLOWLIST` | staff ids, then beta ids, then empty | Optional. Who can use savings while it's in beta. Empty = everyone. |
| `SAVINGS_PENALTY_SWEEP_ENABLED` | `false` (no early-break fee since 14 Nov 2026) | Sweeps early-break fees to `SAFEHAVEN_REVENUE_ACCOUNT` daily. Kept for a possible future fee. |

Fixed in code instead of env:

- Early withdrawal (one per Locked goal, up to 50%, no fee: `EARLY_WITHDRAWAL_MAX_BPS`), penalty (0) and terms version: constants in `src/app/savings/savings-config.ts`.
- Daily reconciliation, the 30-minute balance sync, transfer-fee sweeps and credit verification: always on; they switch off only when SafeHaven is mocked (local dev and tests).
- The migration script's production host: `DEFAULT_PRODUCTION_HOSTS` in `src/app/wallets/wallet-master-migration.ts`.

## Behaviour changes users and support will notice

- **Balances that were too high drop to the real SafeHaven figure** (Phase 4).
- **Transfers can show "processing"** when SafeHaven hasn't answered; they settle automatically and the user is notified.
- **Starting a transfer needs SafeHaven's estimated charge up front** (about ₦10.75–₦16.13 for bank transfers); the unused part is released after SafeHaven answers.
- **Some incoming credits' history rows appear a minute or two later** (the balance updates as soon as SafeHaven has the money).
- **A balance can't be spent if SafeHaven can't be reached** and the balance hasn't been synced in the last 10 minutes; the user is asked to try again.
- **Payment-request refunds are real transfers** back to the user; the payment-request account must hold enough money.
- **Gifts SafeHaven answers "Pending"** show "processing" and are recorded for the organisation once confirmed (usually within a minute).
