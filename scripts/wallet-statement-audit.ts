/*
 * READ-ONLY. Explains why a wallet's stored balance differs from SafeHaven,
 * by putting each user's full SafeHaven statement next to our transaction
 * rows, transaction by transaction. Writes nothing to the database and
 * moves no money.
 *
 * Users: those in a wallet-master-migration report whose stored balance
 * differs from SafeHaven once savings and fees owed are taken out.
 *
 * Run (PowerShell, from bridgepay-server):
 *   $env:NODE_ENV = "production"; node node_modules/ts-node/dist/bin.js -r tsconfig-paths/register --transpile-only scripts/wallet-statement-audit.ts --report=wallet-report-2026-11-12.csv --i-know-this-is-production; Remove-Item Env:NODE_ENV
 * Options: --user=<id>,<id>  (only these)   --gap-ms=300
 *
 * How lines are matched (learned 12 Nov 2026):
 *   - the statement's paymentReference is SafeHaven's session id (0902…);
 *     our reference is inside the narration ("…|BPT-DR-<id>|…");
 *   - a book transfer's recipient sees the SENDER's BPT-DR-<id>; their own
 *     row is BPT-CR-<same id>;
 *   - SafeHaven's charges (NIP Commission, NIP VAT) and our fee sweep are
 *     separate lines naming the same BPT-DR reference;
 *   - without fromDate/toDate the statement only covers the last few days,
 *     so it is read in 30-day windows from the user's first transaction.
 *
 * Writes:
 *   wallet-audit-summary-<time>.csv  one row per user: the gap and how much
 *     of it the findings explain
 *   wallet-audit-findings-<time>.csv one row per finding:
 *     safehaven_only    a statement line with no transaction row of ours
 *     not_on_statement  a completed row of ours that SafeHaven never moved
 *     status_mismatch   SafeHaven moved the money but our row isn't completed
 *     amount_mismatch   both exist but SafeHaven moved a different amount
 *                       (usually its charges, which we didn't record)
 *   `effect_kobo` is how much the finding adds to (stored − SafeHaven).
 *   Summary also has stored_minus_rows_net_kobo (balance changes with no
 *   transaction row behind them, e.g. direct edits) and
 *   safehaven_minus_statement_net_kobo (0 when the statement is complete).
 */
import { SAVINGS_TRANSACTION_TYPES } from '../src/app/transactions/schemas/transaction.schema';
import { Refused, day, nairaToKobo, open, readCsv, run, sleep, stamp, value, writeCsv } from './lib/ops-script';

type Line = { _id?: string; type?: string; amount?: number; paymentReference?: string; sessionId?: string; narration?: string; transactionDate?: string };

const DAY = 86_400_000;
const DONE = ['completed', 'successful', 'success'];
// Our references in narrations: BPT-DR-…, BPT-PR-…, BPT-REF-…, BPT-COM-…, BPD-… (gifts), BPW-…, SHM-…, SHW-…, ASST-CWD-…
const REF_RE = /[A-Z]{2,5}(?:-[A-Z]{2,4})*-[0-9A-Za-z]{16,}/g;

const isCredit = (l: Line) => /credit/i.test(l.type ?? '');
const shSession = (l: Line) => l.sessionId || l.paymentReference || '';
const describe = (l: Line) =>
  `${(l.transactionDate ?? '').slice(0, 19)} ${isCredit(l) ? '+' : '-'}${(nairaToKobo(l.amount) / 100).toFixed(2)} "${l.narration ?? ''}"`;

/** What we recorded as moving through SafeHaven for this row, in kobo. */
function recordedKobo(tx: any): number {
  const f = tx.fee_kobo ?? {};
  if (tx.mode === 'CREDIT') return Number(tx.amount ?? 0);
  return (
    Number(tx.amount ?? 0) +
    Number(f.total_bridgepay ?? 0) +
    Number(f.safehaven_fee ?? 0) +
    Number(f.safehaven_vat ?? 0) +
    Number(f.safehaven_stamp_duty ?? 0)
  );
}

/** Ids other than our reference that a row might share with its statement line. */
function otherIds(tx: any): string[] {
  const m = tx.meta ?? {};
  const r = tx.safehaven_response ?? {};
  return [m.safehaven_session_id, m.sessionId, m.payment_reference, m.paymentReference, m.safehaven_reference, r.sessionId, r.data?.sessionId]
    .filter((v) => typeof v === 'string' && v.length > 0)
    .map(String);
}

async function fullStatement(sh: any, accountId: string, from: Date, to: Date, gapMs: number) {
  const seen = new Map<string, Line>();
  for (let start = from.getTime(); start <= to.getTime(); start += 30 * DAY) {
    const end = Math.min(start + 30 * DAY - 1, to.getTime());
    for (let page = 0; page < 50; page++) {
      const batch: Line[] = await sh.accounts().getStatement(accountId, { page, limit: 100, fromDate: day(new Date(start)), toDate: day(new Date(end)) });
      for (const l of batch) seen.set(l._id ?? `${l.transactionDate}|${l.amount}|${l.narration}`, l);
      if (batch.length < 100) break;
      await sleep(gapMs);
    }
    await sleep(gapMs);
  }
  return [...seen.values()];
}

async function main() {
  const reportFile = value('--report');
  if (!reportFile) throw new Refused('--report=<wallet-master-migration report CSV> is required');
  const only = value('--user')?.split(',').filter(Boolean);
  const gapMs = Number(value('--gap-ms') ?? 300);
  const report = await readCsv(reportFile);
  const targets = report.filter((r) => {
    if (only) return only.includes(r.user_id);
    if (r.error || r.safehaven_kobo === '') return false;
    return Number(r.safehaven_kobo) - Number(r.saved_kobo) - Number(r.owed_kobo) - Number(r.old_balance_kobo) !== 0;
  });
  console.log(`${targets.length} users to audit from ${reportFile}`);

  const { models, safeHaven, close } = await open({ safeHaven: true });
  const at = stamp();
  const summary: Record<string, string | number>[] = [];
  const findings: Record<string, string | number>[] = [];
  try {
    for (const [i, r] of targets.entries()) {
      const allRows = await models.transaction
        .find({ user_id: r.user_id })
        .select('reference type mode status amount fee_kobo created_at meta safehaven_response description')
        .lean<any[]>();
      // Savings moves never touch SafeHaven; they only count in rows_net below.
      const txs = allRows.filter((t) => !SAVINGS_TRANSACTION_TYPES.includes(t.type));
      const account = await models.account.findOne({ user_id: r.user_id }).select('created_at').lean<any>();
      const first = Math.min(
        ...txs.map((t) => new Date(t.created_at).getTime()),
        account?.created_at ? new Date(account.created_at).getTime() : Date.now(),
      );
      let statement: Line[] = [];
      let error = '';
      try {
        statement = await fullStatement(safeHaven, r.safehaven_id, new Date(first - 2 * DAY), new Date(Date.now() + DAY), gapMs);
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }

      const byRef = new Map<string, any>(txs.map((t) => [t.reference, t]));
      const byOther = new Map<string, any>();
      for (const t of txs) {
        for (const id of otherIds(t)) byOther.set(id, t);
        // Incoming bank credits are stored as "<SafeHaven session id>-CREDIT".
        if (/-CREDIT$/.test(t.reference)) byOther.set(t.reference.replace(/-CREDIT$/, ''), t);
      }
      const linesOf = new Map<any, Line[]>();
      const add = (f: Record<string, string | number>) => findings.push({ user_id: r.user_id, account_number: r.account_number, ...f });

      for (const l of statement) {
        // Longest first, so a fee sweep's BPT-SWP-BPT-DR-… row wins over the transfer it names.
        const named = [...((l.narration ?? '').match(REF_RE) ?? [])].sort((a, b) => b.length - a.length);
        let tx: any;
        for (const ref of named) {
          // Our own row (a credit naming our own debit is money sent back for
          // it); for a credit naming someone else's BPT-DR, our BPT-CR twin.
          tx = byRef.get(ref) ?? (isCredit(l) ? byRef.get(ref.replace(/^BPT-DR-/, 'BPT-CR-')) : undefined);
          if (tx) break;
        }
        tx ??= byOther.get(shSession(l)) ?? (l.paymentReference ? byOther.get(l.paymentReference) : undefined);
        if (!tx) {
          const kobo = nairaToKobo(l.amount);
          add({ finding: 'safehaven_only', date: l.transactionDate ?? '', statement: describe(l), effect_kobo: isCredit(l) ? -kobo : kobo });
          continue;
        }
        linesOf.set(tx, [...(linesOf.get(tx) ?? []), l]);
      }

      for (const tx of txs) {
        const lines = linesOf.get(tx) ?? [];
        const done = DONE.includes(String(tx.status).toLowerCase());
        const recorded = recordedKobo(tx);
        // Net money SafeHaven moved for this row, in the row's own direction.
        const net = lines.reduce((s, l) => s + (isCredit(l) === (tx.mode === 'CREDIT') ? 1 : -1) * nairaToKobo(l.amount), 0);
        const sign = tx.mode === 'CREDIT' ? -1 : 1; // a debit SafeHaven made that we didn't raises (stored − SafeHaven)
        const base = {
          date: new Date(tx.created_at).toISOString(),
          reference: tx.reference,
          our_type: tx.type,
          our_mode: tx.mode,
          our_status: tx.status,
          recorded_kobo: recorded,
          statement_kobo: net,
          statement: lines.map(describe).join(' | '),
        };
        if (!lines.length) {
          if (done) add({ finding: 'not_on_statement', ...base, effect_kobo: -sign * recorded });
          continue;
        }
        if (!done) {
          // Legacy "processing" rows are settled separately (legacy-held-check), so no effect counted here.
          if (net !== 0) add({ finding: 'status_mismatch', ...base, effect_kobo: String(tx.status).toLowerCase() === 'processing' ? 0 : sign * net });
          continue;
        }
        if (net !== recorded) add({ finding: 'amount_mismatch', ...base, effect_kobo: sign * (net - recorded) });
      }

      const gap = Number(r.old_balance_kobo) - (Number(r.safehaven_kobo) - Number(r.saved_kobo) - Number(r.owed_kobo));
      const mine = findings.filter((f) => f.user_id === r.user_id);
      const explained = mine.reduce((s, f) => s + Number(f.effect_kobo ?? 0), 0);
      const count = (k: string) => mine.filter((f) => f.finding === k).length;
      // Internal consistency: what our completed rows add up to, and what the statement adds up to.
      const rowsNet = allRows
        .filter((t) => DONE.includes(String(t.status).toLowerCase()))
        .reduce((s, t) => s + (t.mode === 'CREDIT' ? 1 : -1) * recordedKobo(t), 0);
      const statementNet = statement.reduce((s, l) => s + (isCredit(l) ? 1 : -1) * nairaToKobo(l.amount), 0);
      summary.push({
        user_id: r.user_id,
        account_number: r.account_number,
        stored_kobo: r.old_balance_kobo,
        safehaven_kobo: r.safehaven_kobo,
        stored_minus_safehaven_kobo: gap,
        explained_kobo: explained,
        unexplained_kobo: gap - explained,
        safehaven_only: count('safehaven_only'),
        not_on_statement: count('not_on_statement'),
        status_mismatch: count('status_mismatch'),
        amount_mismatch: count('amount_mismatch'),
        statement_lines: statement.length,
        transaction_rows: allRows.length,
        // stored − (completed credits − completed debits): balance changes with no row behind them
        stored_minus_rows_net_kobo: Number(r.old_balance_kobo) - rowsNet,
        // SafeHaven balance − (statement credits − debits): 0 when the statement is complete
        safehaven_minus_statement_net_kobo: Number(r.safehaven_kobo) - statementNet,
        error,
      });
      console.log(`${i + 1}/${targets.length} ${r.account_number}: gap ${gap}, explained ${explained}, unexplained ${gap - explained} (${statement.length} statement lines, ${txs.length} rows)${error ? ` ERROR ${error}` : ''}`);
    }
    await writeCsv(
      `wallet-audit-summary-${at}.csv`,
      ['user_id', 'account_number', 'stored_kobo', 'safehaven_kobo', 'stored_minus_safehaven_kobo', 'explained_kobo', 'unexplained_kobo', 'safehaven_only', 'not_on_statement', 'status_mismatch', 'amount_mismatch', 'statement_lines', 'transaction_rows', 'stored_minus_rows_net_kobo', 'safehaven_minus_statement_net_kobo', 'error'],
      summary,
    );
    await writeCsv(
      `wallet-audit-findings-${at}.csv`,
      ['user_id', 'account_number', 'finding', 'date', 'reference', 'our_type', 'our_mode', 'our_status', 'recorded_kobo', 'statement_kobo', 'effect_kobo', 'statement'],
      findings,
    );
  } finally {
    await close();
  }
}

run(main);
