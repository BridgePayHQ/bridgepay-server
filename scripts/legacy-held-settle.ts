/*
 * Closes the legacy "processing" debits listed in a REVIEWED
 * legacy-held-check CSV, using its `decision` column (completed / failed;
 * empty = skip).
 *
 * What it changes: only each transaction row's status (and audit fields
 * in meta). It does NOT touch any wallet, does NOT call SafeHaven, moves
 * no money and sends no notifications. Balances are put right afterwards
 * by the wallet migration, which reads them from SafeHaven, so a failed
 * transfer's money (still at SafeHaven) becomes available again there,
 * and a completed one (already gone) stops being counted twice.
 *
 * Guards, per row: the transaction must still be a processing DEBIT with no
 * meta.settlement (legacy), for the same user, reference and amount as the
 * CSV. Anything else is skipped and reported.
 *
 * Dry run first (default; writes nothing to the database):
 *   node node_modules/ts-node/dist/bin.js -r tsconfig-paths/register --transpile-only scripts/legacy-held-settle.ts --confirm=<reviewed.csv> --i-know-this-is-production
 * Then for real:
 *   node node_modules/ts-node/dist/bin.js -r tsconfig-paths/register --transpile-only scripts/legacy-held-settle.ts --confirm=<reviewed.csv> --apply --i-know-this-is-production
 * A row the old code marked failed although SafeHaven paid it: same, with
 * --current-status=failed (decision completed). Still only the row's status.
 * Both write legacy-held-settle-<dry-run|applied>-<time>.csv with the outcome per row.
 */
import { Types } from 'mongoose';
import { Refused, flag, open, readCsv, run, stamp, value, writeCsv } from './lib/ops-script';

const DECISIONS = ['completed', 'failed'] as const;
type Decision = (typeof DECISIONS)[number];

async function main() {
  const file = value('--confirm');
  if (!file) throw new Refused('--confirm=<reviewed legacy-held-check CSV> is required');
  const apply = flag('--apply');
  // Normally the rows are stuck "processing". --current-status=failed corrects a row the
  // old code marked failed although SafeHaven paid it (found by wallet-statement-audit).
  const from = (value('--current-status') ?? 'processing').toLowerCase();
  if (!['processing', 'failed'].includes(from)) throw new Refused('--current-status must be processing or failed');
  const rows = await readCsv(file);
  for (const col of ['transaction_id', 'user_id', 'reference', 'amount_kobo', 'decision']) {
    if (rows.length && !(col in rows[0])) throw new Refused(`${file} has no "${col}" column; is it a legacy-held-check report?`);
  }
  const { models, close } = await open({ safeHaven: false });
  console.log(`Mode: ${apply ? 'APPLY (writes transaction statuses)' : 'dry run (writes nothing)'}; ${rows.length} rows in ${file}`);
  const results: Record<string, string>[] = [];
  const now = new Date();
  try {
    for (const r of rows) {
      const decision = r.decision.toLowerCase() as Decision;
      const done = (outcome: string, detail = '') => {
        results.push({ transaction_id: r.transaction_id, reference: r.reference, user_id: r.user_id, amount_kobo: r.amount_kobo, decision: r.decision, outcome, detail });
        console.log(`${r.reference}: ${outcome}${detail ? ` (${detail})` : ''}`);
      };
      if (!r.decision) {
        done('skipped', 'no decision');
        continue;
      }
      if (!DECISIONS.includes(decision)) {
        done('skipped', `decision "${r.decision}" is not completed or failed`);
        continue;
      }
      if (r.transaction_id && !Types.ObjectId.isValid(r.transaction_id)) {
        done('skipped', 'bad transaction_id');
        continue;
      }
      const guard = {
        // Without a transaction_id the row is found by its (unique) reference.
        ...(r.transaction_id ? { _id: new Types.ObjectId(r.transaction_id) } : {}),
        user_id: r.user_id,
        reference: r.reference,
        amount: Number(r.amount_kobo),
        mode: 'DEBIT',
        status: from,
        'meta.settlement': { $exists: false },
      };
      if (!r.transaction_id && (await models.transaction.countDocuments({ reference: r.reference })) !== 1) {
        done('skipped', 'reference does not identify exactly one transaction; give transaction_id');
        continue;
      }
      const tx = await models.transaction.findOne(guard).select('_id').lean();
      if (!tx) {
        const current = await models.transaction.findOne(r.transaction_id ? { _id: r.transaction_id } : { reference: r.reference }).select('status amount user_id reference meta.settlement').lean<any>();
        done('skipped', current ? `changed since the check: status ${current.status}, amount ${current.amount}${current.meta?.settlement ? ', now tracked by the new code' : ''}` : 'transaction not found');
        continue;
      }
      if (!apply) {
        done('would_update', `${from} → ${decision}`);
        continue;
      }
      const res = await models.transaction.updateOne(guard, {
        $set: {
          status: decision,
          'meta.legacy_settled_at': now.toISOString(),
          'meta.legacy_settled_by': 'scripts/legacy-held-settle.ts',
          'meta.legacy_settlement_basis': r.reason ?? '',
          'meta.resolution_note': r.note || r.reason || '',
          ...(decision === 'failed' ? { 'meta.error': r.note || r.reason || 'Closed as failed after checking with SafeHaven' } : {}),
        },
      });
      done(res.modifiedCount === 1 ? 'updated' : 'skipped', res.modifiedCount === 1 ? `${from} → ${decision}` : 'changed while updating');
    }
    await writeCsv(`legacy-held-settle-${apply ? 'applied' : 'dry-run'}-${stamp()}.csv`, ['transaction_id', 'reference', 'user_id', 'amount_kobo', 'decision', 'outcome', 'detail'], results);
    const count = (o: string) => results.filter((x) => x.outcome === o).length;
    console.log(apply ? `Done: ${count('updated')} updated, ${count('skipped')} skipped.` : `Dry run: ${count('would_update')} would be updated, ${count('skipped')} skipped. Nothing was written.`);
  } finally {
    await close();
  }
}

run(main);
