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

- [ ] SafeHaven check: the agreement covers savings goals and the customer-facing wording (the penalty is BridgePay's fee; no SafeHaven approval needed)
- [ ] Ask SafeHaven: direct charges on sub-accounts, and whether tier balance caps apply → audit doc §4 "Still to confirm"
- [ ] Lawyer review of the savings terms
- [ ] Terms text finalised and versioned (`SAVINGS_TERMS_TEXT` + `DEFAULT_TERMS_VERSION` in `savings-config.ts`; later set from the admin dashboard)

---

## Phase 0: server ledger fixes → Plan §3

`bridgepay-server` · (blocks: turning `SAVINGS_ENABLED` on)

- [x] **P0.1** Profile sync: compare SafeHaven with `wallet + Σ plans + unswept`, never the wallet alone. Dashboard: `naira_balance = wallet.balance`, `lock_balance = Σ plans` (`users.service.ts:93-180`) → Plan §3
- [x] **P0.2** Pre-transfer check: `SafeHaven − Σ plans − unswept ≥ amount + estimated charge`, for bank **and** book transfers (`transfers.service.ts:497`) → Plan §3
- [x] **P0.3** Include SafeHaven's charge in the available-balance check (fee table estimate, then the real charge). A transfer never takes the wallet below zero (`transfers.service.ts:418-430, 606`) → Plan §3
- [x] **P0.4** No refund once a transfer request has been sent and the outcome is unknown. Hold the money, settle by status query (TQS), add a recovery cron. Move notifications out of the `try`. Treat "Pending" as pending (`confirmBankTransfer`, `confirmBookTransfer`) → Plan §3
- [x] **P0.5** Book transfer: write the recipient's `BPT-CR-` record **before** crediting their wallet (`confirmBookTransfer`) → Plan §3
- [x] **P0.6** Verify consumer credits against the SafeHaven statement before crediting, reusing `merchants/credit-verification.ts` and the pending-credit pattern (`safehaven-webhook.service.ts:279`) → Plan §3
  - [ ] If P0.6 slips: the 24-hour hold stopgap (credits from the last 24h can't move into savings until reconciliation passes) → Plan §3
- [x] **P0.7** Consumer fee sweeps: create a `fee_sweeps` record and a retry cron to replace the fire-and-forget `executeFeeSweep` (`transfers.service.ts:702`) → Plan §3
- [x] **P0.8** Outside debits when the wallet is short: allow a negative wallet and alert ops, instead of FAILED-and-ignore (`safehaven-webhook.service.ts:659`) → Plan §3
- [x] **P0.9** Daily per-user reconciliation + ops alert in both directions. Store results in `ledger_reconciliations`; batch and rate-limit `getAccount` calls (new `ledger-reconciliation.service.ts`) → Plan §3
- [x] **P0.10** (merchant, not blocking) F1: book in-app gifts only on Completed. F2: use `isSafeHavenMocked()` in giving → Plan §3
- [x] **P0.11** `stripSensitive`: CREDIT `previous_balance = balance − (amount − charges)`. **This is a bug today** and can ship on its own (`transaction.schema.ts`) → Plan §3, §4.6

### Phase 0 tests → Plan §4.7 "Phase 0"

- [x] Profile sync with savings present doesn't raise the available balance
- [x] Transfer timeout → held, not refunded
- [x] Book transfer step order: a webhook arriving mid-transfer doesn't double-credit
- [x] A forged credit webhook is not credited
- [x] Reconciliation flags a ₦1 difference
- [x] Incoming credit with a SafeHaven fee shows the correct `previous_balance` (P0.11)

### Phase 0 done when

- [ ] All of the above are deployed
- [ ] Daily reconciliation has run **at least a week** with savings off, and every mismatch has been explained or fixed → Plan §7 step 1

---

## Phase 1: server savings module → Plan §4

`bridgepay-server` · flag off (`SAVINGS_ENABLED=false`)

### Module setup → Plan §4.1

- [x] Create `src/app/savings/` with the layout in Plan §4.1, following `NEST_CODING_STYLE.md`
- [x] `savings-config.ts`: lengths, penalty, minimums, plan limit, terms version (values from D1–D6)
- [x] Env config: `SAVINGS_ENABLED`, `SAVINGS_ALLOWLIST` (penalty % and terms version are constants in `savings-config.ts`) → Plan §4.6

### Schemas → Plan §4.2

- [x] `SavingsPlan` (`savings_plans`) with all fields and indexes; money in whole kobo (`WHOLE_KOBO`)
- [x] `SavingsMove` (`savings_moves`): `BPV-<ulid>` reference, idempotency key unique per user, cron keys `auto:<planId>:<runDate>` / `maturity:<planId>`
- [x] `Wallet`: add `pending_savings_moves: string[]`
- [x] `SavingsPenaltySweep`: copy of the merchant fee-sweep schema, `BPT-SVP-<ulid>`
- [x] `TransactionType`: add `SAVINGS_DEPOSIT`, `SAVINGS_WITHDRAWAL`, `SAVINGS_BREAK` → Plan §4.6
- [x] Shared constant `SAVINGS_TRANSACTION_TYPES` → Plan §4.6

### Moves → Plan §4.3

- [x] Deposit (wallet → plan): the four guarded, replay-safe steps with markers and a lease
- [x] Withdraw (plan → wallet): Flexible, or Locked once matured
- [x] Break (Locked, early): debit the whole plan, credit `balance − penalty`, record the penalty owed, plan → `BROKEN`
- [x] Recovery cron: finish moves `PENDING`/`APPLIED` for more than 60s (copy `PurposeMovesService.resumeInterrupted`)
- [x] Pre-move rules: user active, KYC tier, flag/allowlist, ownership (`{ _id, user_id }`), minimums, plan limit, maturity rules
- [x] PIN on every D7 action, sharing the transfer PIN lockout counter → Plan §1 D7, §4.3

### API → Plan §4.4

- [x] `GET /savings/config`
- [x] `GET /savings/summary`
- [x] `GET /savings/plans?status=` (paginated)
- [x] `POST /savings/plans` (PIN, idempotency key, terms acceptance, optional first deposit + auto-save)
- [x] `GET /savings/plans/:id`
- [x] `PATCH /savings/plans/:id` (PIN when turning on or changing auto-save)
- [x] `POST /savings/plans/:id/deposits` (PIN, idempotency key)
- [x] `POST /savings/plans/:id/withdrawals` (PIN, idempotency key)
- [x] `GET /savings/plans/:id/break-quote`
- [x] `POST /savings/plans/:id/break` (PIN, quote, idempotency key)
- [x] `DELETE /savings/plans/:id` (PIN, `withdraw_remaining`, guarded close; `SAVINGS_LOCKED` for a Locked plan with money) → Plan §1 D11
- [x] `GET /savings/plans/:id/moves` (paginated)
- [x] Admin: `GET /admin/users/:id/savings`, `GET /admin/savings/reconciliation`, `POST /admin/savings/moves/:id/resolve` (audited)
- [x] Error codes: `SAVINGS_LOCKED`, `SAVINGS_PLAN_LIMIT`, `SAVINGS_MIN_AMOUNT`, `SAVINGS_NOT_ENABLED`
- [x] Extend `INSUFFICIENT_FUNDS` with `{ available_kobo, shortfall_kobo, flexible_saved_kobo }`
- [x] Document every endpoint in `ENDPOINTS.md`

### Crons → Plan §4.5

- [x] Finish interrupted moves (every minute)
- [x] Auto-save (every 15 min): runs once per period, skips when short, pauses after 3 skips, notifies
- [x] Maturity (hourly): `MATURED`, then pay out per D4
- [x] Penalty sweep (daily 02:30 Lagos), copying `MerchantFeeSweepService`
- [x] Reconciliation (daily 03:00 Lagos): add Σ plans and unswept penalties to P0.9

### Transactions → Plan §4.6

- [x] One `Transaction` row per completed move, using the type/mode/description table in Plan §4.6
- [x] `reference` = the move's `BPV-…` reference; write it before `COMPLETED`; a duplicate key = already written
- [x] `meta.channel = 'Savings'` plus the plan fields; no row for a skipped auto-save or a failed move
- [x] Exclude `SAVINGS_TRANSACTION_TYPES` from the daily transfer limit (`tier.service.ts:367`)
- [x] Exclude them from inflow/outflow (`users.service.ts:303`)
- [x] Exclude them from admin volume and counts (`admin.service.ts:55-66, 335, 456`); penalty revenue only from `COMPLETED` penalty sweeps

### Other server changes → Plan §4.6

- [x] Dashboard: `lock_balance = Σ active plans` (with P0.1)
- [x] No `ReferralEvents.TRANSACTION_COMPLETED` for savings moves
- [x] `wallet.credited` per the decision in Pre-work
- [x] Socket: `emitBalanceUpdate` + a new `savings_update` event after each move
- [x] Notifications: `NotificationActivityType.SAVINGS`, `reference_type: 'savings_plan'` (deposit, auto-save ran/skipped/paused, maturity, break)
- [x] Account deletion (`account-purge.service.ts`): block, or pay out to the wallet first, while plans hold money
- [x] Webhook: add `BPT-SVP-` to the internal-transfer skip list
- [x] Admin user detail: show available vs saved

### Phase 1 tests → Plan §4.7

- [x] Crash after each move step, then replay: balances change exactly once
- [x] Two ₦40k deposits racing on a ₦67k wallet: one succeeds, one fails
- [x] Every spend path (bank, book, payment request, gift) is refused when the wallet is short, even though SafeHaven has enough
- [x] The worked example (₦100k total, send ₦70k) → Plan §0
- [x] Locked withdrawal before maturity → `SAVINGS_LOCKED`; maturity boundary in Lagos time
- [x] Penalty rounded to whole kobo, minimum applied
- [x] Auto-save running twice in one period debits once; skip when short; pause after 3
- [x] Delete: refused with money in it; "withdraw all & delete" works; a delete racing an auto-save never closes a plan with money in it
- [ ] PIN required on every D7 action; wrong PINs count toward the shared lockout
- [x] Savings moves don't affect the transfer limit, inflow/outflow or admin volume
- [x] Each move writes exactly one transaction row, including after a replay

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

---

## Progress log

**10 Nov 2026: server implementation started** (`src/app/savings/`, flag off).

Done (ticked above): P0.1, P0.2, P0.9, P0.11 and the whole Phase 1 server module (schemas, moves, API, crons, transactions, exclusions, admin, docs), with 16 integration tests in `src/app/savings/savings.integration.spec.ts` (in-memory MongoDB). The full server suite passes (35 suites, 323 tests).

Defaults used while decisions are open (change in `src/app/savings/savings-config.ts`):
- D1–D6 as suggested in Plan §1. The terms text in `/savings/config` is a placeholder until SafeHaven and the lawyer approve it.
- The Locked countdown starts at creation.
- `wallet.credited` is not emitted for savings withdrawals.
- Maturity payout key is `maturity:<planId>:<balance>` (not `maturity:<planId>`), so a payout that failed because a deposit landed retries for the new balance.
- Account deletion is blocked while goals hold money (the user withdraws first), rather than paying out automatically.

Notes for the next steps:
- Consumer PINs have no attempt counter today (transfers and gifts use a plain bcrypt compare), so there is no "shared lockout" to join yet. Savings uses the same check; when a counter is added for transfers, call it from `SavingsAccessService.checkPin` too.
- P0.1: the dashboard `naira_balance` is now the available (wallet) balance, not the live SafeHaven balance. The upward sync raises the wallet to SafeHaven − savings − unswept penalties − transfers in flight, guarded on the balance it read.
- P0.9 is built but off (`LEDGER_RECONCILIATION_ENABLED`). Until P0.7 lands, unswept consumer transfer fees will show up as "SafeHaven has more" mismatches.
- New env vars are in `.env.example`: `SAVINGS_ENABLED`, `SAVINGS_ALLOWLIST`, `SAVINGS_PENALTY_BPS`, `SAVINGS_TERMS_VERSION`, `SAVINGS_PENALTY_SWEEP_ENABLED`, `LEDGER_RECONCILIATION_ENABLED`.

Still to do on the server: P0.3–P0.8, P0.10, the remaining Phase 0 tests, and the Phase 1 tests for spend paths and total exclusions.

**10 Nov 2026: P0.6, P0.8, P0.10 done.**
- P0.6: consumer credit webhooks are held in `consumer_pending_credits` and credited only once the SafeHaven statement shows them, for the statement amount less SafeHaven's fee (`src/app/webhooks/services/consumer-credits.service.ts`). Not found: retried with backoff (1, 2, 5, 10, 15, 30 min, then hourly) for 24 hours, then `unconfirmed` with nothing credited; ops are emailed (MerchantOpsAlertsService) and can recheck via `POST /admin/consumer-credits/:id/recheck`. One statement line credits once. Mock mode credits on the webhook. (Its kill switch was later removed: always on unless mocked.) The dashboard sync no longer raises the wallet for held credits.
- P0.8: an outside debit when the wallet is short is applied anyway (wallet goes negative), recorded COMPLETED with `meta.overdrawn` / `meta.shortfall_kobo`, logged as an error and listed in the ops email ("Customer wallets below zero").
- P0.10: a gift SafeHaven answers "Pending" stays PROCESSING (`meta.awaiting_bank`) and is booked only when the status query says Completed; the debit webhook no longer completes gifts. Giving uses `isSafeHavenMocked()`.
- Tests: `src/app/webhooks/consumer-credits.integration.spec.ts` (forged credit, late credit booked once, fee, duplicate line, mock/production switch, short-wallet debit), plus giving and ops-alert specs. Not changed: the reconciliation (P0.9) does not yet subtract held credits, so a credit waiting for the statement shows as a short-lived "SafeHaven has more" mismatch.

**10 Nov 2026: P0.3, P0.4, P0.5, P0.7 done** (consumer transfers, `src/app/transfers/`).
- P0.3: confirm debits `amount + BridgePay fee + estimated SafeHaven charge` (`safehaven-charges.ts`: bank fee + VAT from `merchants/transfer-pricing.ts`, ₦10.75 up to ₦1M and ₦16.13 above; ₦0 for book). The real charge always comes from SafeHaven's answer (`fees + vat + stampDuty`): any unused hold is returned; a larger charge is taken only as far as the wallet allows (`WalletService.debitUpTo`, never below zero), the shortfall logged as `OPS ALERT` and stored in `meta.safehaven_charge_shortfall_kobo`. No charge in the answer: the hold is kept (`meta.safehaven_charge_unconfirmed`). The SafeHaven pre-check now covers the hold too. `forceDebit` is no longer used by transfers. Book transfers now read SafeHaven's charges as well (C6).
- P0.4: `TransfersService.executeTransfer` (bank and book) + `TransferSettlementService`. Failures before the request (pre-check, name enquiry) and definite refusals (`classifyProviderFailure` rejected/not_sent, or "Failed") refund. No definite answer: held as PROCESSING (`meta.outcome_unknown`), never refunded. "Pending" stays PROCESSING. Recovery cron every minute: status query (TQS, by session id or our reference, backoff 1/5/15/60 min) → complete or fail-and-refund; flagged `meta.needs_review` after 24 h (still held, still queried); debited-but-never-sent → refunded; interrupted around the debit → review. The debit webhook still flips PROCESSING → COMPLETED (unchanged); the cron then finishes the bookkeeping (charges, recipient credit, fee sweep, referral event) once via `meta.settlement`. Notifications are outside the money path. Ops: `GET /admin/transfers/held`, `POST /admin/transfers/:id/resolve`.
- P0.5: the recipient's `BPT-CR-…` record (same reference and idempotency key the credit webhook uses) is written first, as PENDING; the wallet is credited only if that write wins, then the record is completed. The recipient is credited only once SafeHaven confirms the transfer. An interrupted credit is flagged `meta.needs_review`.
- P0.7: `fee_sweeps` (`ConsumerFeeSweep`, reference `BPT-SWP-<ulid>`, one record per transfer): recorded before the sweep transfer; refused → `failed`, retried every 10 min with backoff (6 attempts, then left for a person; fresh reference each try); no answer → `needs_review` (counted as swept); a backfill creates missing records. `SavingsLedgerService.unsweptFeesKobo` = fees on completed transfers marked `meta.fee_sweep_tracked` − sweeps taken; added to `lockedKobo`, to the reconciliation (`unswept_fees_kobo`) and subtracted from the penalty sweep's spare. Transfers from before this change are not counted (their fees were swept with no record). `transfersInFlightKobo` now uses `meta.held_kobo` (includes the charge hold). Ops: `GET /admin/fee-sweeps`, `POST /admin/fee-sweeps/:id/retry`. Always on (its env var was later removed).
- Tests: `src/app/transfers/transfers.integration.spec.ts` (17, in-memory MongoDB): timeout held then settled by TQS, refusal and "Failed" refunded once, Pending held then hold trued up, webhook-completed transfer finished once, notification failure doesn't refund, charge above the hold never goes below zero, refused when the wallet is short with savings present, refused when SafeHaven less savings can't cover it, book recipient credited once (incl. credit webhook mid-transfer), book with unknown outcome credits only on confirmation, crash after debit refunded, fee sweep refused/retried, no-answer sweep, backfill.
- Still open: the debit webhook marks a held transfer COMPLETED on its word (not verified with TQS); it should hand consumer transfers to `TransferSettlementService.applyProviderStatus` after a status query, like `WithdrawalsService.applyTransferWebhook`. The Phase 1 "every spend path" test covers bank transfers only (not book, payment requests, gifts).

**10 Nov 2026: integration gaps between the transfer and webhook work closed.**
- No double refund: a credit to the sender that carries one of their own transfers' reference, `reversalReference` or session id (SafeHaven sending the money back) is never credited while the transfer is held. ConsumerCreditsService marks the held credit with `own_transfer_id`, asks `TransferSettlementService.checkWithProvider` to settle the transfer on a status query (a failed one is refunded once by `failAndRefund`), and drops the credit (`duplicate`) once the transfer is FAILED. Only money back from a COMPLETED transfer (which can no longer be refunded) is credited, after the usual statement check. Both states are final, so the two paths can never both pay. The same holds for gifts.
- The debit webhook no longer completes a held consumer transfer on its word: for `BPT-DR-…` it calls `TransferSettlementService.applyTransferWebhook`, which runs a status query on a final-looking status (`Completed`, `Failed`, `Reversed`, `Cancelled`) and settles on SafeHaven's answer (like `WithdrawalsService.applyTransferWebhook`). A forged "Failed" can't refund and a forged "Completed" can't complete. The webhook module now imports TransfersModule.
- Held credits in the ledger: `SavingsLedgerService.outsideWallet` returns every part of the rule besides the wallet, plus `pending_credits_kobo` (credits held for the statement). The dashboard sync and the reconciliation both read it. The sync never raises the wallet for held credits. The reconciliation stores `pending_credits_kobo` and treats a positive difference up to that amount as a match (with a note), because a real held credit is already at SafeHaven and a forged one is not.
- `INSUFFICIENT_FUNDS` details (`available_kobo`, `shortfall_kobo`, `flexible_saved_kobo`) on `/transfers/initiate` (needed = amount + BridgePay fee + estimated SafeHaven charge, the same total confirm holds, so initiate now also refuses when only the charge hold is short), payment request wallet funding and gifts.
- Tests: `src/app/savings/savings-boundaries.integration.spec.ts` (11: bank/book/payment request/gift refused on a short wallet with savings at SafeHaven; savings moves left out of the daily limit, inflow/outflow and the admin summary; profile sync with savings and with a held credit; reconciliation ₦1 difference and held-credit allowance), plus 6 in `consumer-credits.integration.spec.ts` (reversal of a held/refunded/completed transfer; debit webhook confirmed by status query both ways). Full suite: 38 suites, 371 tests.
- Still open: SafeHaven's exact reversal payload is unconfirmed. Matching uses reference, `reversalReference` and session id; check it against a real reversal on staging.

**10 Nov 2026: wallet balance model (master/available).** Full write-up: `WALLET_BALANCE_MODEL.md`; plan §9.
- `wallet.balance` is now AVAILABLE = `master_balance − saved_kobo − held_kobo − owed_kobo`, recomputed in every write by `WalletLedgerService` (`src/app/wallets/services/wallet-ledger.service.ts`, global `WalletLedgerModule`), the only writer of wallet money. `master_balance` is a copy of SafeHaven's balance (`syncMaster`, guarded by `master_version`). `atomicDebit` / `atomicCredit` / `forceDebit` / `debitUpTo` are removed.
- Holds (`balance_holds`, unique reference, wallet marker `active_holds`, recovery cron every minute): transfers, gifts and payment-request funding are sync (live) → guarded hold → send → capture / release. "Refund-once" is now release-once (`TransferSettlementService.failAndRelease`). Transfers in `needs_review` keep their hold.
- Credit webhooks only trigger a sync; the statement check (P0.6) gates the history row and notification. Every webhook naming a consumer account syncs it (internal transfers too). Outside charges: a sync and a row.
- Savings moves: `savingsIn` / `savingsOut` (saved ±, a break's penalty to owed), same markers and guards. Fee/penalty sweeps take owed and master down together when they complete (`settleSweep`, once); a fee sweep in review stays owed and is rechecked hourly.
- Payment requests: one wallet funding at a time (claim on `safehaven_debit_reference`), unknown/Pending outcomes held and settled by a 5-minute status-query cron; refunds are now a real SafeHaven transfer back to the user (`BPT-REF-`, once per request via `refund_reference`), previously a ledger-only credit with the money still in the PR account.
- Referral commissions: already a real SafeHaven transfer into the referrer's account, so just a sync.
- Dashboard: throttled sync (15 s), `naira_balance = max(0, available)`, `lock_balance = saved_kobo`, plus `master_balance`, `balance_synced_at`. The "raise wallet" sync and "cap display" logic are gone.
- Reconciliation now checks master vs SafeHaven (syncs on a difference), saved vs Σ goals, held vs Σ open holds, owed vs unswept. Background sync cron every 30 min (`WALLET_MASTER_SYNC_CRON_ENABLED`).
- Admin: components on `bank_info` and `/admin/users/:id/savings`; `POST /admin/users/:id/wallet/sync`.
- Mock mode: no SafeHaven reads; credits add to master and captures/charges take from it, once per reference.
- Migration: `scripts/wallet-master-migration.ts` (`--report` read-only CSV; `--apply --confirm=<file>` guarded per user; refuses a production-looking target without `--i-know-this-is-production`). A wallet not migrated is filled in by its first sync.
- Tests: `src/app/wallets/wallet-ledger.integration.spec.ts` (15), `src/app/wallets/wallet-master-migration.integration.spec.ts` (5), and the transfer, consumer-credit, savings, boundaries and giving specs rewritten for the model. Full suite: 40 suites, 396 tests.
- Still open: a PR refund transfer that is refused or unanswered is left for a person (no retry job); a held transfer's money can be counted twice (understated) between SafeHaven debiting it and our capture.
- 11 Nov 2026: env trimmed to `SAVINGS_ENABLED`, `SAVINGS_ALLOWLIST`, `SAVINGS_PENALTY_SWEEP_ENABLED`. Removed (entries above are history): `SAVINGS_PENALTY_BPS`, `SAVINGS_TERMS_VERSION` (now constants in `savings-config.ts`), `LEDGER_RECONCILIATION_ENABLED`, `WALLET_MASTER_SYNC_CRON_ENABLED`, `CONSUMER_FEE_SWEEP_ENABLED`, `CONSUMER_CREDIT_VERIFICATION_ENABLED` (always on, off only when SafeHaven is mocked), `WALLET_MIGRATION_PRODUCTION_HOSTS` (constant in the migration module).
- 24 Nov 2026: savings switches removed. `SAVINGS_ENABLED` and `SAVINGS_ALLOWLIST` (savings is on for everyone; only the KYC tier gates money in) and `SAVINGS_PENALTY_SWEEP_ENABLED` with the penalty sweep job (no early-break fee; no goal was broken while one applied). Delete all three from deployed env.
