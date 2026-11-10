# Savings: TODO

Task list for the savings feature. **The source of truth is [SAVINGS_IMPLEMENTATION_PLAN.md](./SAVINGS_IMPLEMENTATION_PLAN.md).** Each task links back to the plan section that explains it (`→ Plan §…`). If a task and the plan disagree, the plan wins: update the plan first, then this list.

Background and audit: [MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md](./MERCHANT_POCKETS_AUDIT_AND_SAVINGS.md).

**Repos:** `bridgepay-server` · `bridgepay-client` (web) · `bridgepay-mobile` (Expo)
**Legend:** `[ ]` to do · `[x]` done · `(blocks: …)` must be done before the named phase

---

## Order of work → Plan §2

```
Pre-work   Decisions + compliance          (blocks: launch; D1–D11 block Phase 1 details)
Phase 0    Server ledger fixes             (blocks: turning SAVINGS_ENABLED on)
Phase 1    Server savings module           (can run in parallel with Phase 0)
Phase 2    Web screens                     (can start on mocks once the API in Plan §4.4 is agreed)
Phase 3    Mobile screens                  (after the web screens are final)
Phase 4    Beta → general release
```

---

## Pre-work: decisions and compliance → Plan §1

### Product decisions (confirm or change the suggested default in Plan §1)

- [ ] D1: Fixed/Locked plan lengths
- [ ] D2: Early break allowed? Penalty % and minimum
- [ ] D3: Top-ups into a Locked plan
- [ ] D4: What happens at maturity (auto-move to wallet?)
- [ ] D5: Auto-save frequencies, skip rule, pause after N skips
- [ ] D6: Limits (max plans, minimum move, minimum KYC tier)
- [x] D7: PIN for create, top-up, withdraw, break, delete, auto-save on/change (**decided**)
- [ ] D8: Final names ("Save" / "Goal" / "Flexible" / "Locked"), plus a trademark check
- [ ] D9: Where penalties go (revenue account)
- [ ] D10: Launch behind `SAVINGS_ENABLED` + allowlist
- [x] D11: Delete only when empty; "Withdraw all & delete" for Flexible/matured; plans are closed, never erased (**decided**)
- [ ] Create flow order: Plan §5.2 says "pick type first". We discussed "name/goal first, then *Lock it?*". Decide, then update Plan §5.2
- [ ] Locked plan countdown: does it start at creation or at the first deposit? Decide, then add to Plan §1
- [ ] `wallet.credited` on savings withdrawal: emit or not (suggested: not) → Plan §4.6 Events

### Compliance gates (block launch) → Plan §1

- [ ] SafeHaven written approval: the feature, the customer-facing wording, the penalty and where it goes
- [ ] Ask SafeHaven: direct charges on sub-accounts, and whether tier balance caps apply → audit doc §4 "Still to confirm"
- [ ] Lawyer review of the savings terms
- [ ] Terms text finalised and versioned (`SAVINGS_TERMS_VERSION`)

---

## Phase 0: server ledger fixes → Plan §3

`bridgepay-server` · (blocks: turning `SAVINGS_ENABLED` on)

- [ ] **P0.1** Profile sync: compare SafeHaven with `wallet + Σ plans + unswept`, never the wallet alone. Dashboard: `naira_balance = wallet.balance`, `lock_balance = Σ plans` (`users.service.ts:93-180`) → Plan §3
- [ ] **P0.2** Pre-transfer check: `SafeHaven − Σ plans − unswept ≥ amount + estimated charge`, for bank **and** book transfers (`transfers.service.ts:497`) → Plan §3
- [ ] **P0.3** Include SafeHaven's charge in the available-balance check (fee table estimate, then the real charge). A transfer never takes the wallet below zero (`transfers.service.ts:418-430, 606`) → Plan §3
- [ ] **P0.4** No refund once a transfer request has been sent and the outcome is unknown. Hold the money, settle by status query (TQS), add a recovery cron. Move notifications out of the `try`. Treat "Pending" as pending (`confirmBankTransfer`, `confirmBookTransfer`) → Plan §3
- [ ] **P0.5** Book transfer: write the recipient's `BPT-CR-` record **before** crediting their wallet (`confirmBookTransfer`) → Plan §3
- [ ] **P0.6** Verify consumer credits against the SafeHaven statement before crediting, reusing `merchants/credit-verification.ts` and the pending-credit pattern (`safehaven-webhook.service.ts:279`) → Plan §3
  - [ ] If P0.6 slips: the 24-hour hold stopgap (credits from the last 24h can't move into savings until reconciliation passes) → Plan §3
- [ ] **P0.7** Consumer fee sweeps: create a `fee_sweeps` record and a retry cron to replace the fire-and-forget `executeFeeSweep` (`transfers.service.ts:702`) → Plan §3
- [ ] **P0.8** Outside debits when the wallet is short: allow a negative wallet and alert ops, instead of FAILED-and-ignore (`safehaven-webhook.service.ts:659`) → Plan §3
- [ ] **P0.9** Daily per-user reconciliation + ops alert in both directions. Store results in `ledger_reconciliations`; batch and rate-limit `getAccount` calls (new `ledger-reconciliation.service.ts`) → Plan §3
- [ ] **P0.10** (merchant, not blocking) F1: book in-app gifts only on Completed. F2: use `isSafeHavenMocked()` in giving → Plan §3
- [ ] **P0.11** `stripSensitive`: CREDIT `previous_balance = balance − (amount − charges)`. **This is a bug today** and can ship on its own (`transaction.schema.ts`) → Plan §3, §4.6

### Phase 0 tests → Plan §4.7 "Phase 0"

- [ ] Profile sync with savings present doesn't raise the available balance
- [ ] Transfer timeout → held, not refunded
- [ ] Book transfer step order: a webhook arriving mid-transfer doesn't double-credit
- [ ] A forged credit webhook is not credited
- [ ] Reconciliation flags a ₦1 difference
- [ ] Incoming credit with a SafeHaven fee shows the correct `previous_balance` (P0.11)

### Phase 0 done when

- [ ] All of the above are deployed
- [ ] Daily reconciliation has run **at least a week** with savings off, and every mismatch has been explained or fixed → Plan §7 step 1

---

## Phase 1: server savings module → Plan §4

`bridgepay-server` · flag off (`SAVINGS_ENABLED=false`)

### Module setup → Plan §4.1

- [ ] Create `src/app/savings/` with the layout in Plan §4.1, following `NEST_CODING_STYLE.md`
- [ ] `savings-config.ts`: lengths, penalty, minimums, plan limit, terms version (values from D1–D6)
- [ ] Env config: `SAVINGS_ENABLED`, `SAVINGS_ALLOWLIST`, `SAVINGS_PENALTY_BPS`, `SAVINGS_TERMS_VERSION` → Plan §4.6

### Schemas → Plan §4.2

- [ ] `SavingsPlan` (`savings_plans`) with all fields and indexes; money in whole kobo (`WHOLE_KOBO`)
- [ ] `SavingsMove` (`savings_moves`): `BPV-<ulid>` reference, idempotency key unique per user, cron keys `auto:<planId>:<runDate>` / `maturity:<planId>`
- [ ] `Wallet`: add `pending_savings_moves: string[]`
- [ ] `SavingsPenaltySweep`: copy of the merchant fee-sweep schema, `BPT-SVP-<ulid>`
- [ ] `TransactionType`: add `SAVINGS_DEPOSIT`, `SAVINGS_WITHDRAWAL`, `SAVINGS_BREAK` → Plan §4.6
- [ ] Shared constant `SAVINGS_TRANSACTION_TYPES` → Plan §4.6

### Moves → Plan §4.3

- [ ] Deposit (wallet → plan): the four guarded, replay-safe steps with markers and a lease
- [ ] Withdraw (plan → wallet): Flexible, or Locked once matured
- [ ] Break (Locked, early): debit the whole plan, credit `balance − penalty`, record the penalty owed, plan → `BROKEN`
- [ ] Recovery cron: finish moves `PENDING`/`APPLIED` for more than 60s (copy `PurposeMovesService.resumeInterrupted`)
- [ ] Pre-move rules: user active, KYC tier, flag/allowlist, ownership (`{ _id, user_id }`), minimums, plan limit, maturity rules
- [ ] PIN on every D7 action, sharing the transfer PIN lockout counter → Plan §1 D7, §4.3

### API → Plan §4.4

- [ ] `GET /savings/config`
- [ ] `GET /savings/summary`
- [ ] `GET /savings/plans?status=` (paginated)
- [ ] `POST /savings/plans` (PIN, idempotency key, terms acceptance, optional first deposit + auto-save)
- [ ] `GET /savings/plans/:id`
- [ ] `PATCH /savings/plans/:id` (PIN when turning on or changing auto-save)
- [ ] `POST /savings/plans/:id/deposits` (PIN, idempotency key)
- [ ] `POST /savings/plans/:id/withdrawals` (PIN, idempotency key)
- [ ] `GET /savings/plans/:id/break-quote`
- [ ] `POST /savings/plans/:id/break` (PIN, quote, idempotency key)
- [ ] `DELETE /savings/plans/:id` (PIN, `withdraw_remaining`, guarded close; `SAVINGS_LOCKED` for a Locked plan with money) → Plan §1 D11
- [ ] `GET /savings/plans/:id/moves` (paginated)
- [ ] Admin: `GET /admin/users/:id/savings`, `GET /admin/savings/reconciliation`, `POST /admin/savings/moves/:id/resolve` (audited)
- [ ] Error codes: `SAVINGS_LOCKED`, `SAVINGS_PLAN_LIMIT`, `SAVINGS_MIN_AMOUNT`, `SAVINGS_NOT_ENABLED`
- [ ] Extend `INSUFFICIENT_FUNDS` with `{ available_kobo, shortfall_kobo, flexible_saved_kobo }`
- [ ] Document every endpoint in `ENDPOINTS.md`

### Crons → Plan §4.5

- [ ] Finish interrupted moves (every minute)
- [ ] Auto-save (every 15 min): runs once per period, skips when short, pauses after 3 skips, notifies
- [ ] Maturity (hourly): `MATURED`, then pay out per D4
- [ ] Penalty sweep (daily 02:30 Lagos), copying `MerchantFeeSweepService`
- [ ] Reconciliation (daily 03:00 Lagos): add Σ plans and unswept penalties to P0.9

### Transactions → Plan §4.6

- [ ] One `Transaction` row per completed move, using the type/mode/description table in Plan §4.6
- [ ] `reference` = the move's `BPV-…` reference; write it before `COMPLETED`; a duplicate key = already written
- [ ] `meta.channel = 'Savings'` plus the plan fields; no row for a skipped auto-save or a failed move
- [ ] Exclude `SAVINGS_TRANSACTION_TYPES` from the daily transfer limit (`tier.service.ts:367`)
- [ ] Exclude them from inflow/outflow (`users.service.ts:303`)
- [ ] Exclude them from admin volume and counts (`admin.service.ts:55-66, 335, 456`); penalty revenue only from `COMPLETED` penalty sweeps

### Other server changes → Plan §4.6

- [ ] Dashboard: `lock_balance = Σ active plans` (with P0.1)
- [ ] No `ReferralEvents.TRANSACTION_COMPLETED` for savings moves
- [ ] `wallet.credited` per the decision in Pre-work
- [ ] Socket: `emitBalanceUpdate` + a new `savings_update` event after each move
- [ ] Notifications: `NotificationActivityType.SAVINGS`, `reference_type: 'savings_plan'` (deposit, auto-save ran/skipped/paused, maturity, break)
- [ ] Account deletion (`account-purge.service.ts`): block, or pay out to the wallet first, while plans hold money
- [ ] Webhook: add `BPT-SVP-` to the internal-transfer skip list
- [ ] Admin user detail: show available vs saved

### Phase 1 tests → Plan §4.7

- [ ] Crash after each move step, then replay: balances change exactly once
- [ ] Two ₦40k deposits racing on a ₦67k wallet: one succeeds, one fails
- [ ] Every spend path (bank, book, payment request, gift) is refused when the wallet is short, even though SafeHaven has enough
- [ ] The worked example (₦100k total, send ₦70k) → Plan §0
- [ ] Locked withdrawal before maturity → `SAVINGS_LOCKED`; maturity boundary in Lagos time
- [ ] Penalty rounded to whole kobo, minimum applied
- [ ] Auto-save running twice in one period debits once; skip when short; pause after 3
- [ ] Delete: refused with money in it; "withdraw all & delete" works; a delete racing an auto-save never closes a plan with money in it
- [ ] PIN required on every D7 action; wrong PINs count toward the shared lockout
- [ ] Savings moves don't affect the transfer limit, inflow/outflow or admin volume
- [ ] Each move writes exactly one transaction row, including after a replay

---

## Phase 2: web client (`bridgepay-client`) → Plan §5

> Read `node_modules/next/dist/docs/` before coding (Next 16, `AGENTS.md`). Design every screen mobile-width first: mobile will copy it exactly.

### Data layer → Plan §5.1

- [ ] `types/savings.ts`
- [ ] `services/savings.ts`: one `X-Idempotency-Key` per confirm screen, reused on retry
- [ ] `hooks/useSavings.ts`: query keys and invalidations as in Plan §5.1
- [ ] Socket: handle `savings_update` in `lib/notification-socket.ts` / `NotificationProvider.tsx`

### Screens → Plan §5.2

- [ ] `app/(protected)/savings/page.tsx`: summary + plans + "New goal"
- [ ] `app/(protected)/savings/new/page.tsx`: create flow (order per the Pre-work decision), terms for Locked plans
- [ ] `app/(protected)/savings/[id]/page.tsx`: detail, progress, history, actions
- [ ] `SavingsSummaryCard`, `PlanCard`
- [ ] `AddMoneySheet` (PIN), `WithdrawSheet` (PIN), `BreakPlanSheet` (quote + PIN), `AutoSaveForm` (PIN), delete / "Withdraw all & delete" (PIN)
- [ ] `SavingsTerms` (text and version from `/savings/config`)
- [ ] Generic `usePinConfirm(action)`, split out of the transfer-only `usePaymentPin`

### Existing screens → Plan §5.3

- [ ] Dashboard: "Lock Balance" → "Savings" (`DashboardMobileWallet.tsx`, `DashboardWalletCard.tsx`); tapping it opens `/savings`
- [ ] Navigation: Savings in `useNavigationData.ts` and `BottomNavigation.tsx`; "Save" in `QuickActions` / `QuickActionsMobile`
- [ ] Transfer: show "Available ₦…"; on `INSUFFICIENT_FUNDS` offer "Move ₦X from Flexible and send"
- [ ] Transactions list, detail, filters (`useTransactionFilters.ts`) and the receipt template: savings types
- [ ] Hide every savings entry point unless `/savings/config` says enabled

### Phase 2 done when

- [ ] Every screen works against the real API on staging
- [ ] Screenshots of the final mobile-width views are handed over for Phase 3

---

## Phase 3: mobile (`bridgepay-mobile`) → Plan §6

> `AGENTS.md`: an **exact copy** of the web mobile view. Build each screen from its screenshot. Don't touch config files.

### Data layer → Plan §6.1

- [ ] Copy `services/savings.ts`, `hooks/useSavings.ts` and the types from web; same invalidations as `hooks/useGiving.ts`

### Screens → Plan §6.2

- [ ] `app/(savings)/_layout.tsx` (Stack, headerShown false)
- [ ] `app/(savings)/index.tsx`
- [ ] `app/(savings)/new.tsx` (step state in a small zustand store, like `useGivingStore`)
- [ ] `app/(savings)/[id].tsx`
- [ ] `app/(savings)/amount.tsx` (add / withdraw)
- [ ] `app/(savings)/success.tsx`
- [ ] `components/savings/`: PlanCard, SummaryCard, BreakPlanSheet, AutoSaveSheet, TermsSheet

### Reuse and changes to existing screens → Plan §6.3

- [ ] `PinSheet` (with biometric option) on every D7 action
- [ ] `WalletCard.tsx`: rename the label; tapping it opens `/(savings)`; "Save" in `QuickActions.tsx`
- [ ] Transfer: "Move from Flexible and send" in `app/(transfer)/amount.tsx` / `ConfirmSheet.tsx`
- [ ] Push notification tap: `reference_type: 'savings_plan'` → `/(savings)/[id]`
- [ ] Ship over the air (JS-only); check that older app versions still work with savings hidden

---

## Phase 4: rollout → Plan §7

- [ ] Phase 0 deployed; reconciliation clean for at least a week with savings off
- [ ] Phase 1 deployed with `SAVINGS_ENABLED=false`
- [ ] Web and mobile released with savings hidden
- [ ] Allowlist on: staff first
- [ ] Allowlist: about 50 beta users; daily reconciliation review; ops alerts on
- [ ] Kill switch tested: `SAVINGS_ENABLED=false` blocks new plans/deposits only; withdrawals, maturity and breaks keep working
- [ ] General release after 2 weeks with no unexplained reconciliation differences
- [ ] Compliance gates above all ticked
