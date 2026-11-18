# Wallet balance model: master / available

_10 Nov 2026. Code: `src/app/wallets/services/wallet-ledger.service.ts` (`WalletLedgerService`)._

## Why

`wallet.balance` used to be a running total we kept ourselves: credits added, debits subtracted. One wrong step (a refund for a transfer SafeHaven actually sent, a missed webhook, a charge we never saw) left it wrong for good. One real user's wallet said ₦941.32 while SafeHaven held ₦1.12. With savings goals living inside the same SafeHaven sub-account, a wrong wallet means savings that don't exist. The rule now: **the wallet always follows SafeHaven, and users never see or spend money that isn't there.**

## The components (per user, all kobo, on the `wallets` document)

| Field | What it is | Changed by |
|---|---|---|
| `master_balance` | A **copy** of SafeHaven's balance for the user's sub-account. Never computed from our own credits and debits. | `syncMaster` (a SafeHaven `getAccount` read); lowered locally only when SafeHaven confirms money left (`capture`, a completed sweep). Mocked SafeHaven: the mocked flows' known deltas. |
| `master_synced_at` | When SafeHaven was last read. | `syncMaster` |
| `master_version` | Bumped on every write to master. | every master write |
| `saved_kobo` | Σ savings goal balances. | savings moves, in the same update as the goal's wallet leg |
| `held_kobo` | Σ active holds: outgoing money (transfers, gifts, payment requests) sent or being sent that SafeHaven hasn't confirmed and taken out of master yet. | `hold`, `release`, `capture` |
| `owed_kobo` | BridgePay's money still in the sub-account: transfer fees (until their fee sweep completes) and savings break penalties (until their penalty sweep completes). | `capture` (+fee), break (+penalty), sweep completed (−) |
| `balance` | **AVAILABLE** = `master_balance − saved_kobo − held_kobo − owed_kobo`. The name is kept because the whole app and both clients read it. | **only** recomputed from the components, in the same atomic update that changes one |

Bookkeeping fields: `active_holds` (references of active holds: the wallet side of each hold record), `ledger_ops` (markers of one-off changes already applied, last 200), `ledger_initialised_at` (the components are filled in), `master_account_status` / `master_can_debit` / `master_can_credit` (from the last read, for the dashboard).

### The invariant

```
balance = master_balance − saved_kobo − held_kobo − owed_kobo        (every write, atomically)
saved_kobo = Σ goal balances                                         (no savings move in flight)
held_kobo  = Σ active balance_holds
owed_kobo  = unswept fees + unswept penalties (from the sweep records)
master_balance ≈ SafeHaven                                           (exact after a sync)
```

Every write is a MongoDB update pipeline: `[{ $set: <component changes> }, { $set: { balance: <the formula> } }]`. No other code writes `balance`; `atomicDebit` / `atomicCredit` / `forceDebit` / `debitUpTo` are gone.

`available` may be negative: SafeHaven holds less than savings + holds + owed (e.g. a SafeHaven charge we didn't expect). That is logged as `OPS ALERT` and emailed by `MerchantOpsAlertsService` ("Customer wallets below zero"), never hidden; the apps show 0.

## Operations

### `syncMaster(userId, { minIntervalMs?, reason? })`
1. Reads the wallet's `master_version` v.
2. Reads SafeHaven live (`getAccount(safehaven_id)`). A missing `accountBalance` or an error keeps the stored master (`ok: false`); it is never zeroed.
3. Writes `{ _id, master_version: v } → master = SafeHaven, master_version = v + 1, recompute`. If the version moved meanwhile (a capture or sweep landed), the read may be stale, so it reads again (3 tries).

Called on every SafeHaven webhook for the account (credit or debit, internal transfers included), right before every spend (`syncForSpend`: live; if SafeHaven can't be read, a master synced in the last 10 minutes is used, otherwise 503), on dashboard load (at most every 15 s per user), after a capture or a sweep, by a cron every 30 minutes (users with a transaction in the last 14 days, skipping any synced in the last 10 minutes, 4 reads a second; always on), and by the daily reconciliation. Mocked SafeHaven (`isSafeHavenMocked`): never reads.

The first sync of a wallet that predates this model fills in every component (the same as the migration, without the review step), so nothing is ever computed from a half-filled wallet. It waits while a savings move is between its legs.

### `hold(userId, reference, amount, kind)` and `reserve(...)`
One guarded update: `{ _id, active_holds ≠ reference, $expr: available ≥ amount } → held += amount, push reference, recompute`. Two spends racing can never both pass when only one fits; a savings deposit uses the same guard. The `balance_holds` record (`reference` unique; `status` pending → active → releasing/capturing → released/captured, or rejected) is written first, so the same reference is never held twice, and a crash between the record and the wallet is recovered by `recoverHolds` (every minute): a pending record is made active if the wallet has the reference, rejected if not; a releasing/capturing record is finished. A rejected hold (not enough money) may be tried again under the same reference. `reserve` = `syncForSpend` + `hold`: the spend flow is **sync (live) → hold (guarded) → send to SafeHaven**.

### `release(reference, reason)`
A definite failure: `held −= amount, pull reference, recompute`. The user has the money back because it never left master. There is no "refund" credit any more. Once per hold (release-once).

### `capture(reference, { takenKobo, owedKobo })`
SafeHaven confirmed the money left. One update: `held −= hold, master −= taken (amount + SafeHaven's real charges from its answer), owed += BridgePay fee, master_version + 1, recompute`; then a sync trues master up. Because the version is bumped, a sync that read SafeHaven before the capture can't overwrite it with a stale figure. Once per hold. A charge above the estimate lowers available by the difference (it really left SafeHaven).

### Fees and penalties (`settleSweep`)
Owed grows on `capture` (the fee) and on a savings break (the penalty). When a fee sweep (`fee_sweeps`, `BPT-SWP-`) or penalty sweep (`BPT-SVP-`) is `completed`: `owed −= amount, master −= amount` in one update (once, marker `fee-sweep:<id>` / `penalty-sweep:<id>`, and the sweep's `ledger_settled_at`), then a sync. A sweep in review keeps the money owed (never shown as the user's); a fee sweep in review is asked about again hourly by status query. The penalty sweep takes `min(penalties owed, owed_kobo + min(0, available))`, after a live sync, so it never takes the user's own money.

### Savings moves (`savingsIn`, `savingsOut`)
- Deposit / auto-save: available → goal: `{ available ≥ amount, marker absent } → saved += amount` plus the goal's `balance_kobo += amount` (two guarded legs with markers, as before).
- Withdrawal / maturity / close: `saved −= amount`.
- Break: `saved −= goal balance, owed += penalty` (available rises by balance − penalty).
No SafeHaven call; master doesn't move.

### Incoming money (`creditReceived`, `debitObserved`)
Real SafeHaven: a sync, nothing else. Mocked: the known amount is added to / taken from master, once per reference.

## Every money path

| Path | Flow |
|---|---|
| Bank / book transfer (`TransfersService`, `TransferSettlementService`) | confirm: `syncForSpend` → `hold(amount + fee + charge estimate)` → send. Completed → `capture(amount + real charge, fee owed)`; Failed/refused → `release`; no answer / Pending → held (status query cron); `needs_review` keeps the hold. Book recipient: `BPT-CR-` row first, then a sync of the recipient (mocked: +amount once). |
| Payment request, wallet funding (`PaymentRequestsService`) | claim the request (`safehaven_debit_reference`), `reserve(total)`, debit row `processing`, send to the PR account. Completed → `capture` + `FUNDED`; definite failure → `release` + unclaim; no answer / Pending → held, settled by a status-query cron every 5 minutes (24 h → review, still held). |
| Payment request refund | A real SafeHaven transfer PR account → user (`BPT-REF-`), once per request (`refund_reference`), then a sync. Refused/unanswered → row left for operations. |
| Gift (`GivingService`, `GivingRecoveryService`) | `reserve(amount)` → send. Completed (or mocked) → `capture`; refused → `release`; no answer / Pending → held, recovery job captures or releases. |
| Savings moves | `savingsIn` / `savingsOut` (see above). |
| Incoming credit webhook | sync; the history row + notification wait for the statement (`ConsumerCreditsService`), so a forged webhook changes nothing and gets no row. Mocked: +amount to master once. |
| Outside debit (SafeHaven charge) | sync; a `DEBIT` row with the balance after (flagged `overdrawn` if available < 0). Mocked: −amount once. |
| Fee / penalty sweeps | owed (on capture / break) until the sweep completes, then `settleSweep`. |
| Referral commission | A real SafeHaven transfer from the revenue account into the referrer's sub-account (`BPT-COM-`): a sync (mocked: +amount once). `commission_balance` is not involved (commissions are paid straight to the main balance; `total_commission_earned` is record-keeping). |

## Reading it

- Dashboard `naira_balance` = `max(0, available)`; `lock_balance` = `saved_kobo`; `master_balance` and `balance_synced_at` are returned too.
- `SavingsLedgerService` re-bases on the components: `lockedKobo` = saved + owed, `transfersInFlightKobo` = held, `insufficientFunds` reads available (details `{ available_kobo, shortfall_kobo, flexible_saved_kobo }`). `unsweptFeesKobo` / `unsweptPenaltiesKobo` / `expectedOwed` stay record-based, for the reconciliation.
- Admin: `bank_info` section of `/admin/users/:id`, `GET /admin/users/:id/savings`, and `POST /admin/users/:id/wallet/sync` (forces a sync, returns the components and active holds).
- Daily reconciliation (`LedgerReconciliationService`, always on unless mocked): master vs SafeHaven (a difference is a missed webhook: reported and synced), saved vs Σ goals, held vs Σ open holds, owed vs unswept fees + penalties, available < 0.

## Behaviour to know about

- While a transfer is held and SafeHaven has already taken the money (it debits on acceptance), a sync lowers master while the hold still counts: available is **understated** by the transfer until it is captured (usually seconds; the status-query cron within minutes). Never overstated.
- A credit's money is available as soon as SafeHaven has it (the webhook's sync), but its "received" row can wait for the statement.
- Transaction rows keep `balance` = the available balance after the event, as best known; `previous_balance` (stripSensitive) is unchanged.

## Migration runbook (report → review → apply)

`scripts/wallet-master-migration.ts` (logic and tests in `src/app/wallets/wallet-master-migration.ts`). It prints the target's host and database (never credentials) first, and refuses a production-looking target (host `cluster0.od9wnka.mongodb.net`, set as `DEFAULT_PRODUCTION_HOSTS` in the script's module, or a database named like `prod`) unless `--i-know-this-is-production` is given.

1. **Report** (read-only), close to deploy time:
   ```
   npx ts-node -r tsconfig-paths/register --transpile-only scripts/wallet-master-migration.ts --report --out=wallet-report.csv
   ```
   Options: `--user=<id>,<id>`, `--limit=N`, `--gap-ms=250` (pause between SafeHaven reads). Columns: `user_id, account_number, safehaven_id, old_balance_kobo, safehaven_kobo, saved_kobo, held_kobo, owed_kobo, new_available_kobo, difference_kobo, already_initialised, fetched_at, error`. `held` = PROCESSING debits (each becomes a hold), `owed` = unswept fees + penalties.
2. **Review** the CSV: every non-zero `difference_kobo` is a user whose balance will change (the ₦941 user goes to ₦1.12). Investigate large or positive ones; remove any row that should not be applied. Rows with an `error` are skipped.
3. **Deploy** the code. Any wallet not yet migrated is filled in by its first sync (same computation), so nobody runs on a half-filled wallet. Never apply while the old code is still running: it would keep `$inc`-ing `balance` behind the components' back.
4. **Apply** the reviewed file, straight after the deploy:
   ```
   npx ts-node -r tsconfig-paths/register --transpile-only scripts/wallet-master-migration.ts --apply --confirm=wallet-report.csv
   ```
   Per user it checks the wallet still holds the report's old balance and isn't on the model yet, and that saved/held/owed are unchanged; otherwise that user is aborted (re-report them, or let their first sync fill them in). Re-running is harmless (`skipped_initialised`).
5. Reconciliation runs nightly on its own; check `GET /admin/savings/reconciliation?status=mismatch` daily.
