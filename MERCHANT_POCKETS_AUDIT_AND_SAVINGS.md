# Merchant Pockets: How They Work, Audit, and the Savings Plan

_Written 9 Nov 2026. Covers `src/app/merchants`, `src/app/giving`, and the parts of `src/app/webhooks`, `src/app/users` and `src/app/transfers` that touch the same money._

---

## 1. How the money is split

### One real account, many ledger pockets

- When an organisation is approved it gets **one corporate sub-account at SafeHaven** (`merchant.safehaven_id`, `merchant.account_number`). Every naira the organisation receives sits in that one account.
- A **pocket** (called a _purpose_ in the code) is only a row in `merchant_purposes` with a `balance_kobo` field (`schemas/purpose.schema.ts`). SafeHaven knows nothing about pockets.
- The organisation record has **no balance field**. What it owns is the sum of its pockets.
- Every organisation starts with a **General** pocket (`is_default: true`) that can't be deleted. It can have up to 50 pockets (`MAX_PURPOSES`). A pocket can only be deleted when its balance is 0 and no move is in flight.
- All money is stored as whole kobo, enforced by the `WHOLE_KOBO` validator.

The rule the whole module protects:

```
SafeHaven account balance  =  Σ pocket balances
                            + payouts already taken from a pocket but not yet out of the account
                            + BridgePay fees not yet swept
```

### Money in

**A. Bank transfer from any bank** (`DonationsService.handleCreditWebhook`, `donations.service.ts:228`)

1. The SafeHaven webhook says a credit arrived. SafeHaven doesn't sign its webhooks, so the webhook is treated only as a claim. It is saved in `merchant_pending_credits`; a unique index on `(merchant_id, reference)` means duplicate deliveries create only one record.
2. The server looks for the credit on the sub-account's **SafeHaven statement** (`credit-verification.ts`). The amount booked is **SafeHaven's**, not the webhook's. The booking is keyed on the statement line's id (`SH:<id>`), so one line can only ever be booked once.
3. If it isn't on the statement yet, the server retries with backoff (1, 2, 5, 10, 15, 30 minutes, then hourly). After 24 hours it marks the credit `UNCONFIRMED` for operations. Nothing is credited.
4. Money coming back from one of our own payouts (`BPW-` / `BPS-` reference, or SafeHaven's reversal flag) goes to `NEEDS_REVIEW`. It is never booked as a payment.

**B. Gift from the BridgePay app** (`GivingService.give`, `giving.service.ts:135`)

1. The donor's wallet is debited with the balance guard.
2. A SafeHaven transfer moves the money from the donor's sub-account to the organisation's sub-account.
3. A donation is recorded straight away with `provider_reference = BPD-…`. The organisation's credit webhook sees the `BPD-` reference and leaves it alone.

**Which pocket gets the money:** an app gift goes to the pocket the donor picked. A bank transfer goes to the pocket whose id is in the narration (`BPP:<pocketId>`), otherwise to General. If that pocket was deleted in the meantime, `creditPurpose()` restores it rather than hide the money (`purpose-credit.ts`).

**Fees on money in** are paid by the organisation, using the pricing sheet in `transfer-pricing.ts`:
- App gift: free up to ₦1,000, then ₦5.
- Bank transfer: bank fee + VAT + BridgePay fee, by weekly volume tier.

The pocket gets `net_kobo = amount − fee`. The fee stays in the SafeHaven account, outside every pocket, until the sweep takes it.

### Moving money between pockets (businesses only)

This is `PurposeMovesService` (`purpose-moves.service.ts`). It changes only the ledger: no SafeHaven call and no fee. Non-profits can't move money between pockets, because donors gave for a stated purpose.

### Money out

This is `WithdrawalsService` (`withdrawals.service.ts`), used for both settlement withdrawals and transfers to any account. Money always leaves from **one pocket**.

1. **Quote.** The server checks the pocket's balance against `amount + fee` and runs a name enquiry on the beneficiary. The quote expires.
2. **Confirm.** The staff member enters their passcode. The daily limit is checked under a short per-organisation lock (`payout_lock_until`). The quote is claimed in one guarded write, so it can only be used once.
3. **Record, then debit.** The withdrawal is saved as `PENDING_DEBIT`. Then the pocket is debited `amount + fee` with a balance guard, and the withdrawal becomes `PROCESSING`.
4. **Send.** Only `amount` leaves through SafeHaven. The fee stays in the account for the sweep.
5. **Settle.** The answer comes from SafeHaven's transaction status query (TQS). A webhook only prompts the server to ask.
   - Completed: `COMPLETED`.
   - Definite failure: `FAILED`, and the pocket is refunded.
   - No clear answer: the money stays held and the server keeps asking. After 24 hours it goes to `NEEDS_REVIEW` for a person.
   - Every settle path claims the status atomically, so a refund can't be paid twice.

### BridgePay's cut: the fee sweep

`MerchantFeeSweepService` sweeps as soon as a fee is earned (a transfer or payout completes, or a gift carrying a BridgePay fee is credited), with a 10-minute backfill that retries anything missed. Always on when `SAFEHAVEN_REVENUE_ACCOUNT` is set (never with SafeHaven mocked). It moves `min(owed, spare)` to `SAFEHAVEN_REVENUE_ACCOUNT`, where:

- `owed  = fees earned − fees already swept`
- `spare = SafeHaven balance − Σ pockets − payouts in flight`

So it never takes more than BridgePay earned, and never more than is actually spare. It skips while a move is in flight, and doesn't ask SafeHaven for the balance when nothing is owed. No minimum. **This is the only code that reads the real SafeHaven balance of a business account.**

### Recovery and reconciliation

- `MerchantLedgerRecoveryService.reconcile()` recomputes each pocket from history:
  `Σ credited net gifts − Σ debited payouts + Σ moves in − Σ moves out`.
  Moves in flight are counted step by step from their markers.
- Operations can run `repairBalances()`. It refuses while money is moving, and only changes a pocket whose balance is unchanged since it was read.
- Organisation closure is blocked until every pocket is at ₦0 and nothing is in flight.

---

## 2. How one pocket is kept from taking another pocket's money

Pockets share one bank account, so the separation is enforced entirely by how the database is written to. There are six rules.

**1. Each pocket is its own document, and every change names exactly one pocket.**
Every write targets a single pocket `_id`. Nothing ever writes to "the organisation's balance", because that field doesn't exist.

**2. Every debit is one atomic write with the balance check in its filter.**

```ts
// withdrawals.service.ts — payout
purposeModel.updateOne(
  { _id: purpose._id, balance_kobo: { $gte: total } },
  { $inc: { balance_kobo: -total } },
);
```

MongoDB checks and changes the document in one step. If the pocket has less than `total`, the filter matches nothing, nothing changes, and the server returns "insufficient balance". Two payouts racing on the same pocket can't both pass. A pocket's balance can never go below zero, so it can never spend money that belongs to another pocket.

**3. Each request is scoped to its organisation.**
Pockets are always looked up as `{ _id, merchant_id, status: ACTIVE }` (`findActive`, `resolvePurpose`, `quote`). One organisation's staff can't name another organisation's pocket.

**4. A move between pockets is the only cross-pocket path, and it is explicit.**
A move is its own record (`merchant_purpose_moves`) with an idempotency key. It runs in steps, and each step does nothing if its marker is already on the pocket:

| Step | Write | Guard |
|---|---|---|
| 1. Hold destination | push `<id>:hold` | destination ACTIVE and not already held |
| 2. Debit source | `$inc −amount`, push `<id>:out` | `balance_kobo ≥ amount` and no `:out` marker |
| 3. Credit destination | `$inc +amount`, push `<id>:in` | no `:in` marker |
| 4. Finish | move → APPLIED, clear markers, → COMPLETED | status check |

Because each step is guarded by its own marker, running the move again (a retry, a second phone, the recovery cron) can't debit or credit twice. A process that crashes partway leaves markers that the cron uses to finish the move. A lease (`lease_until`) keeps two actors from applying it at the same time.

**5. Pockets can't vanish with money in them.** Deleting a pocket needs `balance_kobo: 0` **and** an empty `pending_moves` in the same filter. Money that lands on a deleted pocket brings it back to life (`creditPurpose`).

**6. History can always rebuild every pocket.** `reconcile()` recomputes each pocket from its gifts, payouts and moves, so any drift shows up per pocket.

**What this does not protect against:** the bank account itself is shared. If the real SafeHaven balance falls below Σ pockets (see findings 3 and 4), every pocket still shows its full balance. Whichever pocket pays out first gets the real money, and the last one's transfer fails at SafeHaven. The separation is exact **inside our ledger**. It is only as good as the check between the ledger and the bank, which doesn't exist yet.

---

## 3. Audit findings

Most of this module is solid: steps safe to replay, debits guarded by balance, record-before-debit, no automatic refund on an unknown outcome, statement checks on incoming credits, and race-safe status claims. These are the problems, most serious first.

### F1. An in-app gift answered "Pending" is booked and never checked again (High)

`giving.service.ts:297-332`. `bookTransfer` only throws on `status === 'Failed'`. A `Pending` answer goes straight on to `donationsService.record(...)`, and the donor's transaction is marked `COMPLETED`. Nothing checks that gift again:
- `GivingRecoveryService` only looks at `PROCESSING` transactions.
- The organisation's credit webhook is deliberately skipped for `BPD-` gifts.

If the transfer later fails or is reversed:
- the pocket keeps money that never arrived;
- the reversal probably lands back in the donor's wallet through the consumer webhook;
- the business can withdraw money that isn't there.

**Fix:** book the donation only on `Completed`. Otherwise leave the transaction `PROCESSING` and let `giving-recovery` book it once TQS says completed.

### F2. The mock switch in giving isn't blocked in production (High, config risk)

The merchant module uses `isSafeHavenMocked()`, which always returns false when `NODE_ENV=production`. `giving.service.ts:369` and `giving-recovery.service.ts:85` read `SAFEHAVEN_MOCK_ENABLED` directly. If that flag is left on in production, gifts "complete" without any transfer:
- pockets are credited with no money behind them;
- the donor's wallet is debited in Mongo only, so it falls out of step with their real SafeHaven balance.

**Fix:** use `isSafeHavenMocked()` in both places.

### F3. Nothing checks that the real balance covers the pockets (Medium)

- No code compares `SafeHaven balance` with `Σ pockets + payouts in flight`.
- The fee sweep just returns 0 when `spare` is negative.
- `reconcile()` only checks pockets against our own records, and only when an admin opens the ledger.
- There is no shortfall alert in `ops-alerts.ts`.
- Debits on a business account that aren't our `BPW-` payouts are dropped silently. In `safehaven-webhook.service.ts`, `handleDebitEvent` finds no consumer account for them and returns.

So a shortfall from any cause (F1, bank charges, a manual debit) stays invisible until a payout fails.

**Fix:** a daily job that, per organisation, alerts ops when `SafeHaven balance < Σ pockets + payouts in flight`. The sweep already fetches every one of these numbers. Also log and alert on unknown debits to business accounts.

### F4. The fee on the way out may not cover SafeHaven's charge (Medium, needs confirming with SafeHaven)

- **Settlement withdrawals** charge a flat ₦15 (`payoutFee` → `FeeService` `BUSINESS_1` / `BANK_TRANSFER`). There is no `fee_breakdown`, so the sweep counts all ₦15 as BridgePay income.
- **Transfers** use the pricing sheet: ₦10–₦15 + VAT as the "bank fee", whatever the amount.
- SafeHaven's **actual** fee is never read from the transfer response. That goes against the existing rule that SafeHaven fee fields come from their response, never hardcoded.

If SafeHaven takes its NIP fee from the business's sub-account, and that fee is above what we charged (standard NIP above ₦50k is about ₦53.75), every large payout leaves the account short of what the pockets say. The sweep's `min()` stops BridgePay taking too much. But nothing catches the shortfall (F3), and the admin summary's "fees unswept" keeps growing.

**Fix:**
- Record `fees` / `vat` / `stampDuty` from each transfer response.
- Confirm with SafeHaven which account their outgoing fee is taken from.
- Confirm whether they charge on incoming credits. We currently charge the organisation bank fee + VAT on incoming bank transfers and count all of it as BridgePay income.

### F5. Money that arrives without a booking is never shown to anyone (Low)

Examples: a credit whose webhook never arrived, or one that appears on the statement after the 24-hour cutoff. It sits in the account outside every pocket. The sweep correctly won't take it, but neither the organisation nor ops is told about it. The F3 job should also report "unallocated" money.

### F6. Repair counts every reviewed gift as credited (Low)

`repairBalances()` clears `review_reason` and stamps `credited_at` on **every** reviewed gift before recalculating, and pockets are then raised to match. That is right for a crash between two writes, but combined with F1 it would make phantom gifts permanent. Resolve reviewed gifts one by one instead.

---

## 4. Can we use this model for savings, with only the one sub-account a user gets at sign-up?

**Yes, it's possible.** Of the options looked at, it's the simplest one that still fits our setup. It changes the earlier recommendation of a second savings sub-account per user. That recommendation depended on things SafeHaven hasn't confirmed: whether one BVN can hold two sub-accounts, and whether a stored `identityId` can be used again. This model needs neither.

### What it looks like

- The user keeps **one SafeHaven sub-account** (the one created at registration).
- Savings plans are ledger buckets, exactly like business pockets: a `savings_plans` collection, each with its own `balance_kobo`, `type` (`FLEXIBLE` / `FIXED`), target, start date, `maturity_date`, status, and auto-save rule.
- `wallet.balance` becomes the **spendable** balance only. Money in a plan isn't in `wallet.balance`.
- The rule becomes:

  ```
  SafeHaven accountBalance  =  wallet.balance  +  Σ savings plan balances  (+ anything in flight)
  ```

- **Moving money into a plan** works like a pocket move: debit `wallet.balance` with the `$gte` guard, then credit the plan. Both steps are safe to replay and keyed by an idempotency key, with a recovery cron. There's no SafeHaven call, so it's **instant and free**, with no fee and no webhook to wait for.
- **Moving money out** debits the plan with the `$gte` guard, then credits `wallet.balance`:
  - **Flexible:** any time.
  - **Fixed:** only on or after `maturity_date`, or as an early break with a penalty if the founder wants one. The penalty is moved to the fee ledger and swept like merchant fees.
  - Money can only ever go **back to the user's own wallet**, never straight to a bank. The existing transfer flow (PIN, limits) then applies as normal.
- **Crons:** auto-save (debit the wallet on schedule; if the balance is short, skip that run and notify), maturity (unlock, and optionally move to the wallet), and recovery for interrupted moves.
- Every move also writes a `Transaction` row (new types, e.g. `SAVINGS_DEPOSIT`, `SAVINGS_WITHDRAWAL`) so it shows in the user's history.

### Why the lock holds

Every consumer spend path already debits through the `wallet.balance` guard:

| Path | Where |
|---|---|
| Book transfer | `transfers.service.ts:829` `atomicDebit` |
| Bank transfer | `transfers.service.ts:467` `atomicDebit` |
| Payment requests | `payment-requests.service.ts:279` `atomicDebit` |
| App gifts | `giving.service.ts:228` `atomicDebit` |

Savings never sit in `wallet.balance`, so none of these can spend them. That is the same reason one business pocket can't spend another's (section 2).

**Regulation:** the money stays in the user's own named account at SafeHaven. Nothing is pooled and BridgePay doesn't hold customer deposits, so the license problem with a central wallet doesn't arise.

### What must change first: places that would unlock or eat savings

These are the parts of today's code that assume the whole SafeHaven balance is spendable. Each one would break the lock if left as it is.

1. **The profile balance sync raises `wallet.balance` to the full SafeHaven balance.** `users.service.ts:117-131`: if the SafeHaven balance is higher than `wallet.balance`, the wallet is set to the SafeHaven balance. With savings inside the account, **the next profile fetch would put every saved naira back into spendable balance.**
   - Compare against `SafeHaven balance − Σ savings` instead.
   - The displayed balance (`nairaBalance = shBalanceNaira`) must also subtract savings.
2. **The pre-transfer check compares against the full SafeHaven balance.** `transfers.service.ts:497-512` lets a transfer through if `SafeHaven balance ≥ amount`. It should use `SafeHaven balance − Σ savings`. This isn't a leak on its own, since `atomicDebit` runs first, but it is wrong and gives a misleading error.
3. **Outside debits that fail the guard.** `safehaven-webhook.service.ts:659-676`: when SafeHaven reports a debit we didn't start and `wallet.balance` is too low, the transaction is marked `FAILED` and nothing else happens. But the real money has already left the account, so it came out of the user's savings at the bank. The ledger now says more is saved than exists.
   - These need an alert and a clear policy, e.g. record the shortfall against the spendable balance and never quietly reduce a plan.
4. **`forceDebit` for SafeHaven fees can push the wallet below zero.** `transfers.service.ts:606`. Same effect as point 3: a negative wallet means the shortfall is being covered by savings at the bank. Block savings withdrawals and alert while the wallet is negative.
5. **Daily reconciliation, per user:** alert when `SafeHaven balance ≠ wallet.balance + Σ plans`. This is the F3 fix applied to consumers, and it matters more here because savings depend on it.
6. **Account deletion** (`account-purge.service.ts`) must block, or pay plans out to the wallet first, while any plan has money.
7. **Admin views and statements** need to show the split (spendable vs saved), because SafeHaven's own statement shows one balance.

### Trade-offs compared with a separate savings sub-account

| | One account + ledger plans (this model) | Separate savings sub-account |
|---|---|---|
| SafeHaven unknowns | None, uses the existing account | Needs SafeHaven to allow a second sub-account per BVN and reuse of `identityId` |
| Speed / cost of saving | Instant, free (ledger only) | A SafeHaven transfer each time, possible fee, wait for webhook/TQS |
| Strength of the lock | As strong as our code (all spend paths are guarded; points 1–4 above must be fixed) | Somewhat stronger: money is in a different account number |
| What the bank sees | One balance | Two balances |
| Pattern already in codebase | Yes: merchant pockets, `purpose-moves.service.ts` | Partially: book transfers |
| Interest | Not possible without a SafeHaven product | Not possible without a SafeHaven product |

**Recommendation:** build savings as ledger plans inside the user's one sub-account, reusing the pocket-move pattern. Fix points 1–5 above as part of the same work: they are what make the lock real. Treat a SafeHaven-side lock (lien, post-no-debit, or a second account) as a possible later upgrade, not a requirement for launch.

### Still to confirm with SafeHaven

1. ~~Can a sub-account holder move money outside BridgePay's API?~~ **Confirmed 9 Nov 2026: no. Our server is the only way a user's account can be debited.** The only debits we don't start ourselves are SafeHaven's own charges.
2. What "direct charges" can SafeHaven apply to a sub-account (the outside debits in point 3), and how often?
3. Do CBN tier balance caps apply to the whole account? Savings count toward it, so a Tier 1 user near the cap couldn't receive more money.
4. Do they offer an interest-bearing product, or a debit lock, that could be added later?

---

## 5. Consumer wallet vs SafeHaven: do they stay in sync today?

`wallet.balance` is kept in step **event by event**: we debit when we send, credit on webhooks, and debit on webhooks for outside charges. **Nothing reconciles it** against SafeHaven's balance afterwards. The one correction (profile fetch) only ever moves the wallet **up**.

### Before a transfer

`TransfersService.confirmTransfer` (`transfers.service.ts:334`):

1. The transfer is claimed `PENDING → PROCESSING` in one write, so it can only be confirmed once, and the PIN is checked.
2. **Early check:** `wallet.balance ≥ amount + BridgePay fee`.
3. **The real check:** `atomicDebit(amount + BridgePay fee)`, one write guarded by `balance ≥ total`.
4. **Bank (NIP) transfers only:** the live SafeHaven balance is fetched and must be `≥ amount`.
   - It compares against `amount` only, not `amount + fees`.
   - If the fetch errors, the transfer goes ahead anyway.
   - Book transfers have no SafeHaven check at all.
5. SafeHaven's own charges (`fees + vat + stampDuty`) are **not** part of any check. They are taken afterwards with `forceDebit`, which can push the wallet below zero.

### How each money movement updates the wallet

| Event | SafeHaven account | `wallet.balance` | Matches? |
|---|---|---|---|
| Bank transfer out | −amount −SafeHaven charges, then −BridgePay fee (sweep `BPT-SWP-…`) | −(amount + BridgePay fee) at confirm, then −SafeHaven charges read from the transfer response (`forceDebit`) | Yes, when everything succeeds |
| Book transfer out | −amount (−any charges), then −BridgePay fee (sweep) | −(amount + BridgePay fee). SafeHaven charges are **not read** (assumed zero) | Yes, if intra-bank is free |
| Book transfer in (recipient) | +amount | +amount, immediately, from the sender's request | Yes |
| Credit from another bank | +amount −charges | +(amount − `fees`) from the webhook. `vat` / `stampDuty` **not subtracted** | Only if no VAT or stamp duty |
| SafeHaven charge (outside debit) | −gross | −gross, guarded. **If the wallet is short: marked FAILED and nothing else happens** | No |
| Fee sweep fails (fire-and-forget) | BridgePay fee stays in user's account | already debited | No: SafeHaven is higher; the profile sync then gives the fee back to the user |
| Profile fetch (`users.service.ts:117`) | — | raised to SafeHaven's balance if it is higher; **never lowered** | Hides drift in one direction only |

### Where they drift apart (findings)

**C1. Refund after SafeHaven has already accepted the transfer (High).** In both `confirmBankTransfer` and `confirmBookTransfer`, the whole flow sits in one `try`. The `catch` re-credits the sender and marks the transfer `FAILED` for **any** error, including:
- `pendingTx.save()` failing;
- the recipient's CREDIT record failing to save;
- `enqueueNotification` failing, which is awaited inside the `try`;
- a timeout on `transfer()`, where SafeHaven may well have paid.

The later debit webhook sees a `FAILED` transaction and skips it (`safehaven-webhook.service.ts:~582`). Result: the wallet keeps money that has already left SafeHaven, permanently.

**Fix:** what the merchant payouts already do. Once the transfer request has been sent, never refund on an unknown outcome. Settle by status query (TQS). Move notifications out of the `try`.

**C2. A book transfer can credit the recipient twice and refund the sender (High).**
- Step C credits the recipient's wallet **before** Step E writes the `BPT-CR-…` record.
- The credit webhook only treats that record as "already processed".
- If the webhook arrives in between, it credits the recipient a second time.
- Step E then fails on the duplicate key, and the `catch` (C1) refunds the sender.

Result: the same transfer credits the recipient twice and costs the sender nothing.

**Fix:** write the `BPT-CR-` record (the idempotency claim) **before** crediting the recipient's wallet, and make the credit conditional on it.

**C3. "Pending" is treated as completed (Medium).** Bank and book transfers are marked `COMPLETED` as soon as SafeHaven doesn't say `Failed`. Failed or reversed debit webhooks are skipped. A reversal credit probably does restore the wallet, but the transaction still says completed.

**C4. Consumer credits trust the webhook (High).** `POST /webhooks/safehaven` is public. The shared secret is optional and SafeHaven documents none. `handleCreditEvent` credits whatever amount the payload claims. The merchant module checks every credit against the SafeHaven statement first; the consumer side doesn't. SafeHaven still won't let fake money leave the account, but the wallet balance shows money that isn't there.

**C5. No downward correction or reconciliation (Medium).** Drift where the wallet is higher than SafeHaven (C1, C2, C4, SafeHaven charges that failed the guard) is never found. Drift where the wallet is lower is silently "fixed" by the profile fetch, so the bugs that cause it stay hidden.

**C6. Smaller gaps (Low).**
- The SafeHaven pre-check ignores fees.
- VAT and stamp duty on incoming credits are not subtracted.
- Book transfers don't read SafeHaven's charges.

### What this means for savings

Moving money into a savings plan is ledger-only, with no SafeHaven call. So any case where the **wallet is higher than SafeHaven** becomes savings that don't exist. These have to land before (or with) savings:

1. Verify consumer credits against the SafeHaven statement, reusing `credit-verification.ts` from the merchant module (C4).
2. Never refund once the transfer request has been sent; settle by TQS (C1, C3).
3. Fix the order of steps in the book transfer (C2).
4. Daily per-user reconciliation: `SafeHaven balance = wallet.balance + Σ plans`, with an alert on any difference, in both directions (C5).
5. Change the profile sync to compare against `SafeHaven balance − Σ plans` (section 4, point 1).

Since our server is the only way an account can be debited, these fixes plus the reconciliation are enough to make the ledger lock trustworthy.
