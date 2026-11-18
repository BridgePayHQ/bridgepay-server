# Savings: Implementation Plan

_Written 9 Nov 2026. Server implementation started 10 Nov 2026 (`src/app/savings/`, flag off); progress is tracked in `SAVINGS_TODO.md`._
_Repos: `bridgepay-server`, `bridgepay-client` (web), `bridgepay-mobile` (Expo)._
_Background and audit: `MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md`._

---

## 0. What we are building

- Each user keeps their **one SafeHaven sub-account**, the one created at sign-up. No new accounts.
- **Savings plans** are buckets in our database, built the same way as merchant pockets.
  - **Flexible:** add or withdraw at any time.
  - **Fixed:** locked until a maturity date. Breaking it early costs a penalty, if we allow early breaks at all.
- `wallet.balance` becomes the **available** (spendable) balance only.
- The rule that must always hold, per user (since 10 Nov 2026 enforced by the wallet balance model, §9 and `WALLET_BALANCE_MODEL.md`):

  ```
  SafeHaven balance = master = available + Σ plan balances + fees/penalties not yet swept + transfers in flight
  ```

- Moves between the wallet and a plan are **ledger-only**: instant, free, no SafeHaven call.
- Money leaving a plan can only go to the user's **own wallet**.
- Our server is the only way a user's account can be debited (confirmed). So the lock is enforced by our code, and every spend path already checks `wallet.balance`.
- No interest at launch.

### Worked example (acceptance test)

A user has ₦100,000 at SafeHaven: ₦67,000 available, ₦20,000 in Fixed, ₦13,000 in Flexible. They try to send ₦70,000.

1. The transfer is refused with `INSUFFICIENT_FUNDS`, and the error says how short they are and how much flexible savings they have.
2. The app offers "Move ₦3,100 from Flexible and send". It never takes from savings automatically.
3. The user accepts: ₦3,100 moves from Flexible to the wallet (ledger only), then the transfer goes through.
4. End state: SafeHaven = wallet + plans + fees still to be swept, to the kobo.

---

## 1. Decisions needed before building

These are product and compliance decisions. Each has a suggested default.

| # | Decision | Suggested default |
|---|---|---|
| D1 | Fixed plan lengths | 30 / 60 / 90 / 180 / 365 days, or a custom date at least 30 days ahead |
| D2 | Early break of a fixed plan | Allowed, with a penalty of 2.5% of the balance (taken as a snapshot when the plan is created); minimum ₦50 |
| D3 | Top-ups into a fixed plan | Allowed until maturity; the maturity date doesn't move |
| D4 | What happens at maturity | Money moves to the wallet automatically, and the user is notified |
| D5 | Auto-save | Daily, weekly or monthly, for a fixed amount. If the wallet is short, skip that run and notify. Pause auto-save after 3 skips in a row |
| D6 | Limits | Up to 10 active plans; minimum move ₦100; KYC Tier 1 or above |
| D7 | PIN needed for | **Decided:** creating, withdrawing from and deleting a plan always need the transaction PIN. So do breaking a plan, turning auto-save on or changing it, and (suggested) manual top-ups. The server checks the PIN, with the same lockout counter as transfers; the apps never decide this. Crons (auto-save, maturity) run on the consent given with the PIN when auto-save was turned on |
| D8 | Naming | Suggested: the feature is **"Save"**, each plan is a **"Goal"**, the two types are **"Flexible"** and **"Locked"**. The dashboard card "Lock Balance" becomes "Savings". Internal/code name stays `savings_plans`. Final wording to be approved by SafeHaven and checked for trademark conflicts |
| D11 | Deleting a plan | Only when the balance is ₦0 and no move is in flight. A Flexible goal with money can use "Withdraw all & delete" (one action, PIN). A Locked goal with money can't be deleted until it matures (or is broken). A deleted plan is closed, not erased: its history and transactions stay |
| D9 | Where penalties go | Swept to `SAFEHAVEN_REVENUE_ACCOUNT` (BridgePay revenue, like transfer fees) |
| D10 | Launch | Behind `SAVINGS_ENABLED`, with an allowlist for staff and beta users first |

**Compliance gates (before launch):**
- SafeHaven's written approval of the feature, the wording and the penalty.
- A lawyer's review of the savings terms.
- The terms are versioned and accepted by the user for each fixed plan.

---

## 2. Order of work

```
Phase 0  Server: ledger correctness fixes        ← required before savings can go live
Phase 1  Server: savings module (flag off)
Phase 2  Web client: savings screens
Phase 3  Mobile: savings screens (copies of the final web mobile views)
Phase 4  Beta (allowlist) → watch reconciliation for 2 weeks → general release
```

Phase 0 and Phase 1 can be built at the same time. **Phase 0 must be deployed before the flag is turned on.** The web client can start on its screens as soon as the API in section 4.4 is agreed, working against mocks.

---

## 3. Phase 0: server fixes the savings depend on

Savings are a ledger split of the real balance. Anything that makes `wallet.balance` higher than the real money creates **savings that don't exist**, so these fixes come first. (The finding numbers refer to `MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md`, section 5.)

| # | Change | Where | Why |
|---|---|---|---|
| P0.1 | The profile sync compares SafeHaven against `wallet + Σ plans + unswept`, never the wallet alone. The dashboard returns `naira_balance = wallet.balance` (available) and `lock_balance = Σ plans` (now real) | `users.service.ts:93-180` | Today the sync would put all savings back into the available balance |
| P0.2 | The pre-transfer check uses `SafeHaven − Σ plans − unswept ≥ amount + estimated SafeHaven charge`. Do this for book transfers too | `transfers.service.ts:497` | Today it compares the full balance against the amount only |
| P0.3 | Include SafeHaven's charge in the available-balance check: estimate it from a fee table, then use the real charge from the response. A transfer must never take the wallet below zero | `transfers.service.ts:418-430, 606` | `forceDebit` can push the wallet negative, which silently takes from savings |
| P0.4 | Never refund once the transfer request has been sent and there's no clear answer. Hold the money and settle by status query (TQS) with a recovery cron, like `WithdrawalsService`. Move notifications out of the `try`. Treat "Pending" as pending, not completed | `confirmBankTransfer`, `confirmBookTransfer` | C1 / C3: a refund after a successful send creates money |
| P0.5 | Book transfers: write the recipient's `BPT-CR-` record **before** crediting their wallet, and credit only if that write succeeds | `confirmBookTransfer` | C2: the recipient can be credited twice and the sender refunded |
| P0.6 | Verify consumer credits against the SafeHaven statement before crediting the wallet. Reuse `merchants/credit-verification.ts` and the pending-credit pattern | `safehaven-webhook.service.ts:279` | C4: a forged webhook creates "available" money that could be moved into savings |
| P0.7 | Record consumer fee sweeps and retry them. Today `executeFeeSweep` is fire-and-forget with no record; replace it with a `fee_sweeps` record plus a retry cron | `transfers.service.ts:702` | Unswept fees must appear in the reconciliation rule |
| P0.8 | Outside debits (SafeHaven's own charges) when the wallet is short: let the wallet go negative and alert ops, instead of marking FAILED and ignoring it. A negative wallet is paid back by the next credit | `safehaven-webhook.service.ts:659` | Otherwise the charge silently comes out of savings |
| P0.9 | **Daily reconciliation per user**, with an ops alert on any difference in either direction. Results stored in `ledger_reconciliations`. Batch the SafeHaven `getAccount` calls and limit their rate | new `ledger-reconciliation.service.ts` | Proves the rule holds, so the savings figure can be trusted |
| P0.11 | `previous_balance` on CREDIT rows: compute `balance − (amount − charges)`, the same way DEBIT rows already add their charges | `transaction.schema.ts` `stripSensitive` | **A bug today**, not only for savings: an incoming bank credit with a SafeHaven fee credits the wallet `amount − fee`, but the receipt shows a previous balance that's too low by the fee. Needed for savings breaks too |
| P0.10 | (Merchant, not blocking savings) F1: only book in-app gifts on Completed. F2: use `isSafeHavenMocked()` in giving | `giving.service.ts`, `giving-recovery.service.ts` | Same type of bug |

P0.6 is the largest item. If it can't be ready in time, an acceptable stopgap is a **24-hour hold**: money credited in the last 24 hours can't be moved into savings until the daily reconciliation has passed for that user.

---

## 4. Phase 1: server savings module

### 4.1 Layout

```
src/app/savings/
  savings.module.ts
  controllers/savings.controller.ts
  controllers/admin-savings.controller.ts
  dtos/savings.dto.ts
  schemas/savings-plan.schema.ts
  schemas/savings-move.schema.ts
  schemas/savings-penalty-sweep.schema.ts
  services/savings-plans.service.ts       # create / list / update / close
  services/savings-moves.service.ts       # deposit / withdraw / break / maturity payout (two-leg moves)
  services/savings-autosave.service.ts    # cron
  services/savings-maturity.service.ts    # cron
  services/savings-penalty-sweep.service.ts
  savings-config.ts                       # lengths, penalty, limits, terms version
```

Conventions follow `NEST_CODING_STYLE.md`: thin controllers, `JwtGuard`, `@CurrentUser()`, HATEOAS links, `mongoose-paginate-v2`, `Logger`, and an entry in `ENDPOINTS.md`.

### 4.2 Schemas (all money is whole kobo, using `WHOLE_KOBO`)

**`SavingsPlan`** (`savings_plans`)
- `user_id`, `name`, `icon`, `color`
- `type`: `FLEXIBLE | FIXED`
- `balance_kobo`, `target_kobo` (required on new goals, ≥ ₦100; null only on goals created before 14 Nov 2026)
- `status`: `ACTIVE | MATURED | BROKEN | CLOSED`
- `start_at`, `maturity_at?` (fixed only; compared at the start of the day, Lagos time)
- `penalty_bps` (snapshot at creation, so later changes to the rules don't affect existing plans)
- `terms_version`, `terms_accepted_at`
- `auto_save`: `{ enabled, amount_kobo, frequency, day, next_run_at, last_run_at, skipped_in_a_row }`
- `pending_moves: string[]`: in-flight markers, as on merchant pockets
- `closed_at`, timestamps
- Indexes: `{user_id, status}`, `{status, maturity_at}`, `{'auto_save.enabled', 'auto_save.next_run_at'}`

**`SavingsMove`** (`savings_moves`)
- `user_id`, `plan_id`
- `kind`: `DEPOSIT | WITHDRAWAL | BREAK | MATURITY_PAYOUT | AUTO_SAVE`
- `amount_kobo`, `penalty_kobo`
- `status`: `PENDING | APPLIED | COMPLETED | FAILED`, plus `failure_reason`
- `reference`: `BPV-<ulid>`, unique
- `idempotency_key`: unique per user. Crons use fixed keys:
  - `auto:<planId>:<runDate>`
  - `maturity:<planId>`
- `initiated_by`: `user | cron | ops`, `lease_until`, `completed_at`
- Index: `{status, created_at}` for recovery

**`Wallet`**: add `pending_savings_moves: string[]` (the wallet side of the markers).

**`SavingsPenaltySweep`**: copies `merchant-fee-sweep.schema.ts`, with reference `BPT-SVP-<ulid>`.

### 4.3 How a move works

This copies `merchants/services/purpose-moves.service.ts`. Each step is one guarded write, does nothing if its marker is already there, and is safe to run again.

**Deposit** (wallet → plan):
1. Write the move as `PENDING`, then take the lease.
2. Debit the wallet: `{ _id, balance: { $gte: amt }, pending_savings_moves: { $ne: "<id>:out" } }` → `$inc -amt`, `$push` the marker. If nothing changed and the marker isn't there, mark the move `FAILED` with "insufficient balance".
3. Credit the plan: `{ _id, status: ACTIVE, pending_moves: { $ne: "<id>:in" } }` → `$inc +amt`, `$push` the marker. If the plan is no longer active, give the money back to the wallet and mark the move `FAILED`.
4. Mark the move `APPLIED`, clear both markers, then mark it `COMPLETED`.

**Withdraw** (plan → wallet): the same steps in the other direction. The plan debit is guarded by `$gte`. It is allowed only if the plan is `FLEXIBLE`, or `FIXED` and matured.

**Break** (fixed, early):
- Debit the plan's whole balance.
- Credit the wallet with `balance − penalty`.
- Record the penalty as owed to BridgePay. It is swept from the user's SafeHaven account to revenue (`BPT-SVP-` reference, added to the webhook's skip list).
- The plan becomes `BROKEN`.

**Recovery:** a cron every minute finishes any move left `PENDING` or `APPLIED` for more than 60 seconds, as `PurposeMovesService.resumeInterrupted` does.

**Rules checked in the service before a move is written:**
- the user is active, KYC tier meets the minimum, and the flag or allowlist is on;
- the plan belongs to the user (`{ _id, user_id }` on every lookup);
- minimum amount, plan limit, and the maturity rules for fixed plans;
- the transaction PIN for every user action listed in D7 (create, top-up, withdraw, break, delete, auto-save on/change), checked with the same lockout counter as transfers.

### 4.4 API (`/api/v1/savings`, `JwtGuard`)

| Method | Path | Body / notes |
|---|---|---|
| GET | `/savings/config` | Plan lengths, penalty %, minimums, plan limit, terms text and version. Clients never hardcode these |
| GET | `/savings/summary` | `{ available_kobo, total_saved_kobo, flexible_kobo, fixed_kobo, active_plans }` |
| GET | `/savings/plans?status=` | List (paginated) |
| POST | `/savings/plans` | `X-Idempotency-Key`. `{ pin, name, type, target_kobo (required, ≥ ₦100), lock_days or maturity_date (fixed), initial_amount_kobo?, auto_save?, accept_terms: true, terms_version, icon, color }`. Creates the plan and the first deposit together |
| GET | `/savings/plans/:id` | Plan, progress, days left, next auto-save |
| PATCH | `/savings/plans/:id` | `{ name, target_kobo, icon, color, auto_save }`. Turning auto-save on needs `pin` |
| POST | `/savings/plans/:id/deposits` | `X-Idempotency-Key`. `{ amount_kobo, pin }` |
| POST | `/savings/plans/:id/withdrawals` | `X-Idempotency-Key`. `{ amount_kobo, pin }`. Flexible, or matured fixed |
| GET | `/savings/plans/:id/break-quote` | `{ balance_kobo, penalty_kobo, you_receive_kobo, quote_id, expires_at }` |
| POST | `/savings/plans/:id/break` | `X-Idempotency-Key`. `{ quote_id, pin }` |
| DELETE | `/savings/plans/:id` | `{ pin, withdraw_remaining?: true }`. Closes the plan: one guarded write `{ _id, user_id, balance_kobo: 0, pending_moves: [] }` → `CLOSED`, auto-save off. With `withdraw_remaining` (Flexible, or matured Locked), the balance moves to the wallet first, then the plan closes. A Locked goal with money before maturity → `SAVINGS_LOCKED` |
| GET | `/savings/plans/:id/moves` | Paginated history |

**Admin:**
- `GET /admin/users/:id/savings`
- `GET /admin/savings/reconciliation?status=mismatch`
- `POST /admin/savings/moves/:id/resolve`: audited, for stuck moves

**Error codes** (added to `ErrorCodes`):
- `SAVINGS_LOCKED`
- `SAVINGS_PLAN_LIMIT`
- `SAVINGS_MIN_AMOUNT`
- `SAVINGS_NOT_ENABLED`
- `INSUFFICIENT_FUNDS`, extended with details `{ available_kobo, shortfall_kobo, flexible_saved_kobo }` so the clients can offer "Move from Flexible"

### 4.5 Crons

| Job | When | Notes |
|---|---|---|
| Finish interrupted moves | every minute | |
| Auto-save | every 15 min | Plans with `next_run_at <= now`. Key `auto:<planId>:<runDate>`, so each period runs once even if the job runs twice. If the wallet is short: skip, increment `skipped_in_a_row`, notify; pause auto-save at 3 |
| Maturity | hourly | `FIXED`, `ACTIVE`, `maturity_at <= now` → `MATURED`, then pay out to the wallet (D4). Key `maturity:<planId>` |
| Penalty sweep | daily 02:30 Lagos | Copies `MerchantFeeSweepService`: record first, status query, review after 24h |
| Reconciliation | daily 03:00 Lagos | From P0.9; now includes Σ plans and unswept penalties |

### 4.6 Changes elsewhere in the server

- **`users.service.ts` dashboard:** `lock_balance = Σ active plan balances`; `naira_balance = wallet.balance` (P0.1).
- **Transactions: every completed move writes one `Transaction` row**, seen from the available (wallet) balance:

  | Move | `type` | `mode` | Amount / fee | Description |
  |---|---|---|---|---|
  | Manual top-up | `SAVINGS_DEPOSIT` | DEBIT | amount | "Moved to Rent goal" |
  | Auto-save | `SAVINGS_DEPOSIT` (`meta.auto_save: true`) | DEBIT | amount | "Auto-save to Rent goal" |
  | Withdrawal | `SAVINGS_WITHDRAWAL` | CREDIT | amount | "Withdrawn from Rent goal" |
  | Maturity payout | `SAVINGS_WITHDRAWAL` (`meta.matured: true`) | CREDIT | amount | "Rent goal matured" |
  | Break (early) | `SAVINGS_BREAK` | CREDIT | amount = plan balance, `fee.total_bridgepay` = penalty (naira) → the user receives the net | "Broke Rent goal early" |
  | Withdraw all & delete | `SAVINGS_WITHDRAWAL` | CREDIT | amount | "Rent goal closed" |

  - **Written exactly once:** `reference` = the move's `BPV-…` reference, and the table already has a unique index on it. The row is written in the move's last step, before `COMPLETED`. A replay or the recovery cron hits the duplicate key and skips it. A crash before the write is finished by the recovery cron.
  - `status: COMPLETED`, `balance` = wallet after the move, `meta`: `{ channel: 'Savings', savings_plan_id, plan_name, plan_type, move_reference, auto_save?, matured?, penalty_kobo? }`.
  - A skipped auto-save or a failed move writes **no** transaction, because no money moved. It appears in the plan's move history and as a notification.
  - **`stripSensitive` (decided: fix, see P0.11):** for CREDIT rows, `previous_balance` must be `balance − (amount − charges)`, not `balance − amount`. A break credits the wallet `amount − penalty`.
  - **Exclude savings types from totals (decided 9 Nov 2026):**
    - `tier.service.ts:367` **daily transfer limit**: exclude every `SAVINGS_*` type. Moving money into or out of savings never uses up the transfer limit.
    - `users.service.ts:303` **inflow / outflow** on the transactions screen: exclude every `SAVINGS_*` type. Moving money into savings isn't spending, and taking it out isn't income. No separate "Saved" total there; the savings screens show it.
    - `admin.service.ts:55-66, 335, 456` **platform volume / revenue**: exclude every `SAVINGS_*` type from volume and transaction counts. Count a break penalty as revenue only once its penalty sweep is `COMPLETED`, read from the sweep records, not from the transaction's fee field.
    - Put the excluded types in one shared constant (e.g. `SAVINGS_TRANSACTION_TYPES`), so any future total excludes them the same way.
- **Events:**
  - Savings moves must **not** emit `ReferralEvents.TRANSACTION_COMPLETED` (no commission on savings).
  - Decide whether a withdrawal to the wallet emits `wallet.credited`. It would trigger payment-request auto-funding; suggest **not** emitting it.
- **Socket:** after each move, `emitBalanceUpdate(userId, wallet.balance)` plus a new `savings_update` event, so the clients refresh their savings data.
- **Notifications:** new `NotificationActivityType.SAVINGS` with `reference_type: 'savings_plan'`, for deposits, auto-save success or skip, maturity, break, and auto-save paused.
- **Account deletion** (`account-purge.service.ts`): block while any plan holds money, or pay plans out to the wallet first, then run the normal checks.
- **Webhook:** savings moves never touch SafeHaven, so no change is needed except adding `BPT-SVP-` to the internal-transfer skip list.
- **Admin service:** show available vs saved on the user detail view.
- **Config:** `SAVINGS_ENABLED`, `SAVINGS_ALLOWLIST`, `SAVINGS_PENALTY_SWEEP_ENABLED`. Penalty % and terms version are constants in `savings-config.ts`.

### 4.7 Server tests

**Move steps:**
- Crash after each step, then replay: the balances change exactly once.
- Two deposits racing on a ₦67,000 wallet (₦40,000 each): one succeeds, one fails.

**Lock:**
- Every spend path (bank transfer, book transfer, payment request, gift) is refused when the wallet balance is short, even though SafeHaven has enough.
- The worked example in section 0.

**Fixed plans:**
- Withdrawal before maturity → `SAVINGS_LOCKED`.
- The maturity boundary in Lagos time.
- The break penalty is rounded to whole kobo, with the minimum applied.

**Crons:**
- Auto-save running twice in one period debits once.
- A skip when the wallet is short.
- Auto-save pauses after 3 skips.

**Phase 0:**
- Profile sync with savings present.
- Transfer timeout → held, not refunded.
- Order of steps in the book transfer.
- A forged credit webhook is not credited.
- Reconciliation flags a ₦1 difference.

---

## 5. Phase 2: web client (`bridgepay-client`)

> Before writing code, read the relevant guides in `node_modules/next/dist/docs/` (Next 16 has breaking changes — `AGENTS.md`).
> The mobile-width view of every screen here is what the mobile app will copy exactly, so design it for mobile first.

### 5.1 Data layer

- `types/savings.ts`: types for config, summary, plan, move and break quote, matching section 4.4.
- `services/savings.ts`: axios calls using the same pattern as `services/referral.ts`. Writes that move money send `X-Idempotency-Key`, generated once per confirm screen and reused on retry.
- `hooks/useSavings.ts`: TanStack Query.
  - Keys: `["savings","summary"]`, `["savings","plans",status]`, `["savings","plan",id]`, `["savings","moves",id,page]`, `["savings","config"]`.
  - Mutations invalidate the savings keys plus `["dashboard"]`, `["recentTransactions"]`, `["transactions"]` (the same set `useGive` invalidates on mobile).
- **Socket** (`lib/notification-socket.ts`, `NotificationProvider.tsx`): listen for `savings_update` and invalidate the `["savings"]` keys.

### 5.2 Routes and screens

```
app/(protected)/savings/page.tsx          # summary + list of plans + "New plan"
app/(protected)/savings/new/page.tsx      # create flow (steps)
app/(protected)/savings/[id]/page.tsx     # plan detail
```

| Screen / component | Contents |
|---|---|
| `SavingsSummaryCard` | Total saved, with flexible and fixed shown separately, and available |
| `PlanCard` | Name, icon and colour, balance, progress toward the target, a "Locked until 12 Jan" badge or "Flexible" |
| Create flow | 1. Pick type → 2. Name, target, icon → 3. (Fixed) length and maturity date + penalty disclosure + terms checkbox → 4. Optional first amount and auto-save → 5. Review → done |
| Plan detail | Balance, progress, days left, next auto-save, move history (paginated), actions |
| `AddMoneySheet` | Amount (shows available), confirm, PIN (D7) |
| `WithdrawSheet` | Amount (flexible, or matured fixed), PIN |
| `BreakPlanSheet` | Fetches the break quote and shows "You'll receive ₦19,500, penalty ₦500", then PIN |
| `AutoSaveForm` | Frequency, day, amount; PIN to turn it on |
| `SavingsTerms` | Terms text and version from `/savings/config` |
| PIN entry | `usePaymentPin` is tied to transfers; pull out a generic `usePinConfirm(action)` and reuse the existing PIN input UI |

### 5.3 Changes to existing screens

- **Dashboard** (`DashboardMobileWallet.tsx`, `DashboardWalletCard.tsx`): rename "Lock Balance" to "Savings"; it already reads `lock_balance`. Tapping it opens `/savings`.
- **Navigation:** add "Savings" to `useNavigationData.ts` and `BottomNavigation.tsx`, and a "Save" button to `QuickActions` / `QuickActionsMobile`.
- **Transfer flow** (`hooks/useTransfer.ts`, `usePaymentPin.ts`, the transfer modals):
  - Show "Available ₦67,000" on the amount screen.
  - On `INSUFFICIENT_FUNDS` with `flexible_saved_kobo ≥ shortfall`, show "Move ₦X from Flexible and send". This makes a withdrawal (with PIN) and then sends the transfer.
- **Transactions** (list, `[id]`, `useTransactionFilters.ts`): labels, icons and a filter for the new savings types; the receipt template handles them too.
- **Feature flag:** hide every savings entry point unless `/savings/config` returns `enabled: true` for this user.

---

## 6. Phase 3: mobile (`bridgepay-mobile`)

> `AGENTS.md`: every screen is an **exact copy** of the web app's mobile view, with the same design tokens, using NativeWind. Wait for screenshots of the final web screens before building each one. Don't touch config files.

### 6.1 Data layer

Copy the web files into `services/savings.ts`, `hooks/useSavings.ts` and `types/` (mobile keeps its own copies). Use the same query keys and invalidations as `hooks/useGiving.ts`.

### 6.2 Routes

```
app/(savings)/_layout.tsx        # Stack, headerShown: false (same as (giving)/_layout.tsx)
app/(savings)/index.tsx          # summary + plans
app/(savings)/new.tsx            # create flow (step state in a small zustand store, like useGivingStore)
app/(savings)/[id].tsx           # plan detail
app/(savings)/amount.tsx         # shared amount screen for add / withdraw
app/(savings)/success.tsx
components/savings/              # PlanCard, SummaryCard, BreakPlanSheet, AutoSaveSheet, TermsSheet
```

### 6.3 What to reuse

- **Flow:** the giving flow `amount.tsx → confirm sheet → PinSheet → success` is the closest existing pattern.
- **PIN:** `components/transfer/PinSheet.tsx` already supports biometric PIN; use it for every action in D7: create, top-up, withdraw, break, delete, and turning on or changing auto-save.
- **Dashboard:** `components/home/WalletCard.tsx` already shows `lockBalance`. Rename the label and make it open `/(savings)`. Add "Save" to `components/home/QuickActions.tsx`.
- **Transfer:** same "Move from Flexible and send" behaviour in `app/(transfer)/amount.tsx` and `components/transfer/ConfirmSheet.tsx`.
- **Push notifications:** handle `reference_type: 'savings_plan'` in the notification tap handler so it opens `/(savings)/[id]`.
- **Release:** this is JS-only, so it can ship over the air (`OtaUpdateModal`). Older app versions keep working: the server enforces the lock, and those users just won't see savings.

---

## 7. Phase 4: rollout

1. Deploy the Phase 0 fixes. Run the daily reconciliation for **at least a week** with savings off, and fix every mismatch it finds.
2. Deploy Phase 1 with `SAVINGS_ENABLED=false`.
3. Release the web and mobile builds; savings stay hidden behind `/savings/config`.
4. Turn savings on for the allowlist (staff, then about 50 beta users). Check reconciliation every day and keep the ops alerts on.
5. General release once 2 weeks of reconciliation have shown no unexplained differences.

**Kill switch:** `SAVINGS_ENABLED=false` blocks new plans and deposits only. Withdrawals, maturity payouts and breaks keep working, so users are never locked out of their money by an outage on our side.

---

## 8. Rough sizing

| Work | Size |
|---|---|
| Phase 0 (P0.1–P0.11) | L. P0.4 and P0.6 are the largest items |
| Phase 1 savings module + crons + tests | L |
| Phase 2 web screens | M |
| Phase 3 mobile screens | M (mostly copying web) |
| Phase 4 beta | 2–3 weeks elapsed |

---

## 9. Balance model: master/available

_Added 10 Nov 2026. Full description and migration runbook: `WALLET_BALANCE_MODEL.md`._

Phase 0 kept `wallet.balance` as our own running total and checked it against SafeHaven (sync upward, cap the display, daily reconciliation). That still left the wallet wrong after any missed step (one user: wallet ₦941.32, SafeHaven ₦1.12). Since savings are a split of the real balance, the product owner's requirement is that the wallet is always in sync with SafeHaven and nobody sees or spends money that isn't there. So the wallet is now **derived** from SafeHaven:

```
master_balance = a copy of SafeHaven's balance (getAccount), never our own sum
saved_kobo     = Σ goal balances (moves change it with the goal)
held_kobo      = Σ active holds (outgoing payments SafeHaven hasn't confirmed)
owed_kobo      = BridgePay fees and break penalties not yet swept
balance (available) = master − saved − held − owed   (recomputed in every write)
```

| Before | Now |
|---|---|
| Spend: `atomicDebit` the wallet, refund on failure | `syncMaster` (live) → guarded `hold` → send → `capture` (confirmed) or `release` (definite failure). No refund credits. |
| Credit webhook: `$inc` the wallet once the statement confirms it | The webhook only triggers a sync; the statement check gates the history row and notification |
| Outside SafeHaven charge: `$inc` negative | A sync; a history row |
| Dashboard: raise the wallet to SafeHaven − locked, cap the display | A throttled sync (15 s); `naira_balance = max(0, available)`, `lock_balance = saved_kobo` |
| Savings move: wallet `$inc` ± | `saved_kobo` ± in the same guarded leg (break: `owed += penalty`) |
| Fees / penalties "unswept" computed from records | `owed_kobo`, reduced (with master) when a sweep completes |
| Payment request refund: a ledger-only credit | A real SafeHaven transfer back to the user, then a sync |
| Reconciliation: SafeHaven vs wallet + parts | master vs SafeHaven, saved vs Σ goals, held vs Σ holds, owed vs unswept |

Consequences for this plan: §3 P0.1 (profile sync), P0.2 (SafeHaven pre-check) and P0.3's "never below zero" are replaced by the live sync and the guarded hold; P0.4's refund-once becomes release-once; P0.6's statement check now gates the row, not the balance; P0.8's negative wallet is a negative *available* (SafeHaven holds less than savings + holds + owed), alerted to ops and shown as 0. The 24-hour-hold stopgap in §3 is no longer needed: a forged credit can't create available money.

Rollout: run the migration report, review it, deploy, apply the reviewed report (`WALLET_BALANCE_MODEL.md`, "Migration runbook"). Wallets not in the report are filled in by their first sync.
