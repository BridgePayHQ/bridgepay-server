/*
 * READ-ONLY. Lists every consumer debit stuck in "processing" from before
 * the balance model (no meta.settlement), and finds out from SafeHaven what
 * happened to each one. Writes nothing to the database and moves no money;
 * the only SafeHaven calls are the sender's statement and the transfer
 * status query (TQS).
 *
 * Why: the old code never closed these rows. The migration counts a
 * processing debit as money still held, so each one would be subtracted
 * from the user's balance a second time. They must be settled
 * (legacy-held-settle.ts) before the migration is applied.
 *
 * How it matches (learned from the first run, 12 Nov 2026):
 *   - SafeHaven doesn't find these by OUR reference (BPT-DR-…): TQS by
 *     paymentReference answers "Unable to locate record" for all of them,
 *     even ones that clearly went out.
 *   - The statement line carries our reference inside its narration
 *     ("NIP Outward Transfer|<note>|BPT-DR-…") and SafeHaven's own session
 *     id (0902…) in its paymentReference field.
 *   So: find the statement debit whose narration contains our reference,
 *   then ask TQS with THAT line's SafeHaven session id. A reversal counts
 *   only if its narration names our reference or that session id.
 *
 * Run (PowerShell, from bridgepay-server):
 *   $env:NODE_ENV = "production"; node node_modules/ts-node/dist/bin.js -r tsconfig-paths/register --transpile-only scripts/legacy-held-check.ts --i-know-this-is-production; Remove-Item Env:NODE_ENV
 * Options: --out=<file.csv>  --gap-ms=300
 *
 * Review `suggested` + `reason`. `decision` is pre-filled only when the
 * answer is definite; fill in the empty ones (completed / failed) or leave
 * them empty to skip. Then pass the file to legacy-held-settle.ts.
 */
import { legacyHeldKobo } from '../src/app/wallets/ledger-sums';
import { day, nairaToKobo, open, run, sleep, stamp, value, writeCsv } from './lib/ops-script';

const COLUMNS = [
  'transaction_id',
  'user_id',
  'account_number',
  'type',
  'reference',
  'created_at',
  'amount_kobo',
  'held_kobo',
  'recipient',
  'statement_debit',
  'safehaven_session_id',
  'tqs_status',
  'tqs_message',
  'reversal_credit',
  'nearby_debits',
  'suggested',
  'reason',
  'decision',
  'note',
];

type Line = { _id?: string; type?: string; amount?: number; paymentReference?: string; sessionId?: string; narration?: string; transactionDate?: string };

const DAY = 86_400_000;
const FAILED_WORDS = ['failed', 'reversed', 'canceled', 'cancelled', 'declined'];
const REF_RE = /BPT-[A-Z]{2,3}-[0-9A-Z]{26}/g;

async function statement(sh: any, accountId: string, from: Date, to: Date, type: 'Debit' | 'Credit') {
  const lines: Line[] = [];
  for (let page = 0; page < 20; page++) {
    const batch: Line[] = await sh.accounts().getStatement(accountId, { page, limit: 100, fromDate: day(from), toDate: day(to), type });
    lines.push(...batch);
    if (batch.length < 100) break;
  }
  return lines;
}

/** SafeHaven's id for a statement line (the 0902… NIP / internal session number). */
const shSession = (l: Line) => l.sessionId || l.paymentReference || '';

const describe = (l: Line) =>
  `${l.transactionDate ?? ''} ₦${(nairaToKobo(l.amount) / 100).toFixed(2)} session=${shSession(l)} "${l.narration ?? ''}"`;

async function main() {
  const { models, safeHaven, close } = await open({ safeHaven: true });
  const gapMs = Number(value('--gap-ms') ?? 300);
  const out = value('--out') ?? `legacy-held-check-${stamp()}.csv`;
  try {
    const txs = await models.transaction
      .find({ mode: 'DEBIT', status: 'processing', 'meta.settlement': { $exists: false } })
      .sort({ created_at: 1 })
      .lean<any[]>();
    const tracked = await models.transaction.countDocuments({ mode: 'DEBIT', status: 'processing', 'meta.settlement': { $exists: true } });
    console.log(`${txs.length} legacy processing debits (${tracked} new-model ones left to the status-check job)`);

    const rows: Record<string, string | number>[] = [];
    for (const [i, tx] of txs.entries()) {
      if (i > 0) await sleep(gapMs);
      const account = await models.account.findOne({ user_id: tx.user_id }).select('account_number safehaven_id').lean<any>();
      const created = new Date(tx.created_at);
      const row: Record<string, string | number> = {
        transaction_id: String(tx._id),
        user_id: tx.user_id,
        account_number: account?.account_number ?? '',
        type: tx.type,
        reference: tx.reference,
        created_at: created.toISOString(),
        amount_kobo: tx.amount,
        held_kobo: legacyHeldKobo(tx),
        recipient: [tx.meta?.recipient_name, tx.meta?.bank_name, tx.meta?.account_number ? `••••${String(tx.meta.account_number).slice(-4)}` : '']
          .filter(Boolean)
          .join(' / '),
      };
      const finish = (suggested: 'completed' | 'failed' | 'review', reason: string) => {
        row.suggested = suggested;
        row.reason = reason;
        row.decision = suggested === 'review' ? '' : suggested;
        row.note = '';
        rows.push(row);
        console.log(`${i + 1}/${txs.length} ${tx.reference} ${tx.type} ${tx.amount} → ${suggested} (${reason})`);
      };

      if (!account?.safehaven_id) {
        finish('review', 'no SafeHaven account for this user');
        continue;
      }

      // 1. The sender's debits from a day before to a week after.
      let debits: Line[];
      let credits: Line[];
      try {
        debits = await statement(safeHaven, account.safehaven_id, new Date(created.getTime() - DAY), new Date(created.getTime() + 7 * DAY), 'Debit');
        credits = await statement(safeHaven, account.safehaven_id, created, new Date(created.getTime() + 60 * DAY), 'Credit');
      } catch (err) {
        finish('review', `could not read the statement: ${err instanceof Error ? err.message : String(err)}`);
        continue;
      }
      const ours = debits.find((l) => (l.narration ?? '').includes(tx.reference));

      // Debits around the same time, and whose they are (another row of ours, or nobody's).
      const near = debits.filter((l) => l !== ours && Math.abs(new Date(l.transactionDate ?? 0).getTime() - created.getTime()) < 30 * 60_000);
      const nearRefs = [...new Set(near.flatMap((l) => (l.narration ?? '').match(REF_RE) ?? []))];
      const owners = nearRefs.length
        ? await models.transaction.find({ reference: { $in: nearRefs } }).select('reference status').lean<any[]>()
        : [];
      const ownerOf = (ref: string) => owners.find((o) => o.reference === ref);
      row.nearby_debits = near
        .map((l) => {
          const ref = (l.narration ?? '').match(REF_RE)?.[0];
          const o = ref ? ownerOf(ref) : undefined;
          return `${describe(l)} [${ref ? (o ? `our row ${ref}: ${o.status}` : `${ref}: not in our database`) : 'no BridgePay reference'}]`;
        })
        .join(' | ');

      // A narration SafeHaven cut short could hold only the start of our reference.
      const partial = debits.find((l) =>
        ((l.narration ?? '').match(/BPT-[A-Z]{2,3}-[0-9A-Z]{6,}/g) ?? []).some((t) => t.length < tx.reference.length && tx.reference.startsWith(t)),
      );
      if (!ours && partial) {
        row.statement_debit = describe(partial);
        finish('review', 'a debit names the start of this reference (narration cut short): check it is this transfer');
        continue;
      }
      if (!ours) {
        finish(
          'failed',
          `no debit naming ${tx.reference} on the statement (${debits.length} debits checked, 1 day before to 7 days after): it never left the account`,
        );
        continue;
      }

      // 2. It went out. What did SafeHaven do with it?
      const session = shSession(ours);
      row.statement_debit = describe(ours);
      row.safehaven_session_id = session;
      let tqs = '';
      if (session) {
        try {
          const answer: any = await safeHaven!.transfers().getStatus({ sessionId: session });
          tqs = String(answer?.status ?? (answer?.responseCode === '00' ? 'completed' : ''));
          row.tqs_status = tqs;
          row.tqs_message = answer?.responseMessage ?? answer?.message ?? '';
        } catch (err) {
          row.tqs_status = 'error';
          row.tqs_message = err instanceof Error ? err.message : String(err);
        }
      }
      const reversal = credits.find((l) => {
        const n = l.narration ?? '';
        return n.includes(tx.reference) || (!!session && (n.includes(session) || shSession(l) === session));
      });
      if (reversal) row.reversal_credit = describe(reversal);

      const s = tqs.toLowerCase();
      if (reversal) finish('failed', 'it went out and SafeHaven sent it back (reversal names this transfer)');
      else if (FAILED_WORDS.includes(s)) finish('failed', `it went out; SafeHaven status: ${tqs}`);
      else if (s === 'completed' || s === 'successful') finish('completed', `debited, SafeHaven status ${tqs}, nothing sent back`);
      else finish('review', `debited on the statement but no definite status (${row.tqs_status || 'no session id'}): check with SafeHaven`);
    }
    await writeCsv(out, COLUMNS, rows);
    const by = (s: string) => rows.filter((r) => r.suggested === s).length;
    console.log(`Summary: ${by('completed')} completed, ${by('failed')} failed, ${by('review')} need a person.`);
  } finally {
    await close();
  }
}

run(main);
