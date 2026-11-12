/**
 * One-time move of every consumer wallet onto the balance model
 * (WALLET_BALANCE_MODEL.md, "Migration runbook"). The CLI is
 * scripts/wallet-master-migration.ts; everything here is plain functions
 * over a Mongoose connection and a SafeHaven balance reader, so it is
 * tested against mongodb-memory-server with SafeHaven mocked.
 *
 *   --report (default, READ-ONLY): for every user with a SafeHaven account,
 *     the live SafeHaven balance (rate-limited) next to the old
 *     wallet.balance, saved (Σ goals), held (PROCESSING debits), owed
 *     (unswept fees + penalties), the new available and the difference.
 *   --apply --confirm=<report.csv>: fills in master/saved/held/owed and
 *     recomputes balance for exactly the users in that reviewed report,
 *     each guarded on its old balance (any activity since aborts that user).
 */
import type { Connection, Model, Types } from 'mongoose';
import { WalletSchema, Wallet } from './schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldSchema,
  HoldKind,
  HoldStatus,
} from './schemas/balance-hold.schema';
import { expectedOwed, legacyHeld, plansKobo } from './ledger-sums';
import { AVAILABLE_EXPR } from './services/wallet-ledger.service';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { SavingsPlan, SavingsPlanSchema } from '../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from '../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';

/** The wallet and account fields the migration reads. */
interface WalletRow {
  _id: Types.ObjectId;
  user_id: string;
  balance: number;
  ledger_initialised_at?: Date | null;
  saved_kobo?: number;
  held_kobo?: number;
  owed_kobo?: number;
}
interface AccountRow {
  user_id: string;
  account_number?: string | null;
  safehaven_id?: string | null;
}

/** The production cluster (host only). Update here if production moves. */
export const DEFAULT_PRODUCTION_HOSTS = ['cluster0.od9wnka.mongodb.net'];
export const PRODUCTION_FLAG = '--i-know-this-is-production';

export interface Target {
  hosts: string[];
  database: string | null;
}

/** Hosts and database of a MongoDB URL, never its credentials. */
export function describeTarget(mongoUrl: string): Target {
  const withoutScheme = mongoUrl.replace(/^mongodb(\+srv)?:\/\//, '');
  const afterCreds = withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1);
  const [hostPart, rest = ''] = afterCreds.split('/', 2);
  const hosts = hostPart
    .split(',')
    .map((h) => h.replace(/:\d+$/, '').trim().toLowerCase())
    .filter(Boolean);
  const database = rest.split('?')[0] || null;
  return { hosts, database };
}

/** Production-looking: a production host, or a database named like production. */
export function isProductionTarget(target: Target, productionHosts: string[]): boolean {
  const prod = productionHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  return (
    target.hosts.some((h) => prod.includes(h)) ||
    /prod/i.test(target.database ?? '')
  );
}

export interface ReportRow {
  user_id: string;
  account_number: string;
  safehaven_id: string;
  old_balance_kobo: number;
  safehaven_kobo: number | null;
  saved_kobo: number;
  held_kobo: number;
  owed_kobo: number;
  new_available_kobo: number | null;
  difference_kobo: number | null;
  already_initialised: boolean;
  fetched_at: string;
  error: string;
}

export const REPORT_COLUMNS: (keyof ReportRow)[] = [
  'user_id',
  'account_number',
  'safehaven_id',
  'old_balance_kobo',
  'safehaven_kobo',
  'saved_kobo',
  'held_kobo',
  'owed_kobo',
  'new_available_kobo',
  'difference_kobo',
  'already_initialised',
  'fetched_at',
  'error',
];

export interface MigrationModels {
  wallet: Model<any>;
  hold: Model<any>;
  account: Model<any>;
  transaction: Model<any>;
  plan: Model<any>;
  move: Model<any>;
  feeSweep: Model<any>;
  penaltySweep: Model<any>;
}

export function modelsFor(connection: Connection): MigrationModels {
  const m = (name: string, schema: Parameters<Connection['model']>[1]): Model<any> =>
    (connection.models[name] as Model<any> | undefined) ?? connection.model(name, schema);
  return {
    wallet: m(Wallet.name, WalletSchema),
    hold: m(BalanceHold.name, BalanceHoldSchema),
    account: m(Account.name, AccountSchema),
    transaction: m(Transaction.name, TransactionSchema),
    plan: m(SavingsPlan.name, SavingsPlanSchema),
    move: m(SavingsMove.name, SavingsMoveSchema),
    feeSweep: m(ConsumerFeeSweep.name, ConsumerFeeSweepSchema),
    penaltySweep: m(SavingsPenaltySweep.name, SavingsPenaltySweepSchema),
  };
}

/** SafeHaven's balance for one sub-account, in kobo (throws if unknown). */
export type BalanceReader = (safehavenId: string) => Promise<number>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function components(models: MigrationModels, userId: string) {
  const [saved, held, owed] = await Promise.all([
    plansKobo(models.plan, userId),
    legacyHeld(models.transaction, userId),
    expectedOwed(
      {
        transaction: models.transaction,
        feeSweep: models.feeSweep,
        move: models.move,
        penaltySweep: models.penaltySweep,
      },
      userId,
      { completedSweepsSettled: true },
    ),
  ]);
  return {
    saved,
    held,
    heldKobo: held.reduce((s, h) => s + h.amount_kobo, 0),
    owedKobo: owed.total_kobo,
  };
}

/** READ-ONLY: one row per user with a SafeHaven account and an NGN wallet. */
export async function buildReport(
  models: MigrationModels,
  readBalance: BalanceReader,
  opts: { gapMs?: number; userIds?: string[]; limit?: number; log?: (s: string) => void } = {},
): Promise<ReportRow[]> {
  const filter: Record<string, unknown> = { safehaven_id: { $nin: [null, ''] } };
  if (opts.userIds?.length) filter.user_id = { $in: opts.userIds };
  let query = models.account
    .find(filter)
    .select('user_id account_number safehaven_id')
    .lean<AccountRow[]>();
  if (opts.limit) query = query.limit(opts.limit);
  const accounts = await query;
  const rows: ReportRow[] = [];
  for (const [i, account] of accounts.entries()) {
    const userId = String(account.user_id);
    const wallet = await models.wallet
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .lean<WalletRow>();
    if (!wallet) continue;
    const base = {
      user_id: userId,
      account_number: String(account.account_number ?? ''),
      safehaven_id: String(account.safehaven_id),
      old_balance_kobo: Number(wallet.balance ?? 0),
      already_initialised: Boolean(wallet.ledger_initialised_at),
      fetched_at: new Date().toISOString(),
    };
    const c = wallet.ledger_initialised_at
      ? {
          saved: Number(wallet.saved_kobo ?? 0),
          heldKobo: Number(wallet.held_kobo ?? 0),
          owedKobo: Number(wallet.owed_kobo ?? 0),
        }
      : await components(models, userId);
    let safehaven: number | null = null;
    let error = '';
    try {
      if (i > 0 && opts.gapMs) await sleep(opts.gapMs);
      safehaven = await readBalance(base.safehaven_id);
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    const available =
      safehaven === null ? null : safehaven - c.saved - c.heldKobo - c.owedKobo;
    rows.push({
      ...base,
      safehaven_kobo: safehaven,
      saved_kobo: c.saved,
      held_kobo: c.heldKobo,
      owed_kobo: c.owedKobo,
      new_available_kobo: available,
      difference_kobo: available === null ? null : available - base.old_balance_kobo,
      error,
    });
    opts.log?.(
      `${userId}: old ${base.old_balance_kobo} → available ${available ?? '?'} (SafeHaven ${safehaven ?? 'unreadable'}, saved ${c.saved}, held ${c.heldKobo}, owed ${c.owedKobo})${base.already_initialised ? ' [already on the model]' : ''}${error ? ` ERROR ${error}` : ''}`,
    );
  }
  return rows;
}

const csvCell = (v: string | number | boolean | null) => {
  const s = v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: ReportRow[]): string {
  return [
    REPORT_COLUMNS.join(','),
    ...rows.map((r) => REPORT_COLUMNS.map((c) => csvCell(r[c])).join(',')),
  ].join('\n') + '\n';
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Parses a report written by toCsv; throws on anything else. */
export function parseCsv(text: string): ReportRow[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
  if (!lines.length || lines[0].trim() !== REPORT_COLUMNS.join(',')) {
    throw new Error('Not a wallet master report (unexpected header)');
  }
  const num = (v: string) => (v === '' ? null : Number(v));
  return lines.slice(1).map((line, i) => {
    const cells = splitCsvLine(line);
    if (cells.length !== REPORT_COLUMNS.length) {
      throw new Error(`Report line ${i + 2} has ${cells.length} columns`);
    }
    const r = Object.fromEntries(REPORT_COLUMNS.map((c, j) => [c, cells[j]])) as Record<string, string>;
    return {
      user_id: r.user_id,
      account_number: r.account_number,
      safehaven_id: r.safehaven_id,
      old_balance_kobo: Number(r.old_balance_kobo),
      safehaven_kobo: num(r.safehaven_kobo),
      saved_kobo: Number(r.saved_kobo),
      held_kobo: Number(r.held_kobo),
      owed_kobo: Number(r.owed_kobo),
      new_available_kobo: num(r.new_available_kobo),
      difference_kobo: num(r.difference_kobo),
      already_initialised: r.already_initialised === 'true',
      fetched_at: r.fetched_at,
      error: r.error,
    };
  });
}

export type ApplyOutcome =
  | 'applied'
  | 'skipped_error'
  | 'skipped_initialised'
  | 'aborted_changed'
  | 'aborted_no_wallet';

export interface ApplyResult {
  user_id: string;
  outcome: ApplyOutcome;
  detail: string;
}

/**
 * Fills in exactly the users of a reviewed report. Per user: the wallet must
 * still hold the old balance the report saw (and not be on the model yet),
 * and saved/held/owed must still be what the report showed; otherwise that
 * user is aborted (re-run the report for them). master is the report's
 * SafeHaven figure; the next sync trues it up.
 */
export async function applyReport(
  models: MigrationModels,
  rows: ReportRow[],
  opts: { log?: (s: string) => void } = {},
): Promise<ApplyResult[]> {
  const results: ApplyResult[] = [];
  const done = (user_id: string, outcome: ApplyOutcome, detail: string) => {
    results.push({ user_id, outcome, detail });
    opts.log?.(`${user_id}: ${outcome}${detail ? ` (${detail})` : ''}`);
  };
  for (const row of rows) {
    if (row.error || row.safehaven_kobo === null) {
      done(row.user_id, 'skipped_error', row.error || 'no SafeHaven balance in the report');
      continue;
    }
    if (row.already_initialised) {
      done(row.user_id, 'skipped_initialised', 'already on the model when reported');
      continue;
    }
    const wallet = await models.wallet
      .findOne({ user_id: row.user_id, currency_code: 'NGN' })
      .lean<WalletRow>();
    if (!wallet) {
      done(row.user_id, 'aborted_no_wallet', 'wallet not found');
      continue;
    }
    if (wallet.ledger_initialised_at) {
      done(row.user_id, 'skipped_initialised', 'filled in since the report (first sync)');
      continue;
    }
    if (wallet.balance !== row.old_balance_kobo) {
      done(row.user_id, 'aborted_changed', `balance is ${wallet.balance}, report saw ${row.old_balance_kobo}`);
      continue;
    }
    const now = new Date();
    await Promise.all([
      models.feeSweep.updateMany(
        { user_id: row.user_id, status: 'completed', ledger_settled_at: null },
        { $set: { ledger_settled_at: now } },
      ),
      models.penaltySweep.updateMany(
        { user_id: row.user_id, status: 'completed', ledger_settled_at: null },
        { $set: { ledger_settled_at: now } },
      ),
    ]);
    const c = await components(models, row.user_id);
    if (
      c.saved !== row.saved_kobo ||
      c.heldKobo !== row.held_kobo ||
      c.owedKobo !== row.owed_kobo
    ) {
      done(
        row.user_id,
        'aborted_changed',
        `now saved ${c.saved}/held ${c.heldKobo}/owed ${c.owedKobo}, report saw ${row.saved_kobo}/${row.held_kobo}/${row.owed_kobo}`,
      );
      continue;
    }
    for (const h of c.held) {
      await models.hold.updateOne(
        { reference: h.reference },
        {
          $setOnInsert: {
            user_id: row.user_id,
            wallet_id: String(wallet._id),
            reference: h.reference,
            amount_kobo: h.amount_kobo,
            kind: HoldKind.LEGACY,
            status: HoldStatus.PENDING,
            planned_taken_kobo: h.amount_kobo,
            planned_owed_kobo: 0,
          },
        },
        { upsert: true },
      );
    }
    const refs = c.held.map((h) => h.reference);
    const master = row.safehaven_kobo;
    const res = await models.wallet.updateOne(
      {
        _id: wallet._id,
        ledger_initialised_at: null,
        balance: row.old_balance_kobo,
        'pending_savings_moves.0': { $exists: false },
      },
      [
        {
          $set: {
            master_balance: master,
            master_synced_at: new Date(row.fetched_at),
            master_version: { $add: [{ $ifNull: ['$master_version', 0] }, 1] },
            saved_kobo: c.saved,
            held_kobo: c.heldKobo,
            owed_kobo: c.owedKobo,
            active_holds: { $literal: refs },
            ledger_ops: { $literal: [] },
            ledger_initialised_at: '$$NOW',
            updated_at: '$$NOW',
          },
        },
        { $set: { balance: AVAILABLE_EXPR } },
      ],
    );
    if (res.modifiedCount !== 1) {
      done(row.user_id, 'aborted_changed', 'wallet changed while applying');
      continue;
    }
    if (refs.length) {
      await models.hold.updateMany(
        { reference: { $in: refs }, status: HoldStatus.PENDING },
        { $set: { status: HoldStatus.ACTIVE } },
      );
    }
    done(
      row.user_id,
      'applied',
      `${row.old_balance_kobo} → ${master - c.saved - c.heldKobo - c.owedKobo}`,
    );
  }
  return results;
}

/**
 * Takes a wallet back off the model so the migration can fill it in from
 * SafeHaven: for a wallet that was filled in by mistake (e.g. a local
 * server in mock mode pointed at this database). Only when nothing on it
 * depends on the ledger fields: no savings, no holds, no pending savings
 * moves. The stored balance is left as it is; master/saved/held/owed go
 * back to their defaults. Never touches SafeHaven.
 */
export async function resetInitialised(
  models: MigrationModels,
  userIds: string[],
  opts: { log?: (s: string) => void } = {},
): Promise<ApplyResult[]> {
  const results: ApplyResult[] = [];
  const done = (user_id: string, outcome: ApplyOutcome, detail: string) => {
    results.push({ user_id, outcome, detail });
    opts.log?.(`${user_id}: ${outcome === 'applied' ? 'reset' : outcome}${detail ? ` (${detail})` : ''}`);
  };
  for (const userId of userIds) {
    const wallet = await models.wallet
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .lean<WalletRow & { active_holds?: string[]; pending_savings_moves?: string[] }>();
    if (!wallet) {
      done(userId, 'aborted_no_wallet', 'wallet not found');
      continue;
    }
    if (!wallet.ledger_initialised_at) {
      done(userId, 'skipped_initialised', 'not on the model; nothing to reset');
      continue;
    }
    const [saved, activeHolds] = await Promise.all([
      plansKobo(models.plan, userId),
      models.hold.countDocuments({ user_id: userId, status: { $in: [HoldStatus.PENDING, HoldStatus.ACTIVE] } }),
    ]);
    if (
      saved !== 0 ||
      activeHolds !== 0 ||
      Number(wallet.saved_kobo ?? 0) !== 0 ||
      Number(wallet.held_kobo ?? 0) !== 0 ||
      (wallet.active_holds?.length ?? 0) > 0 ||
      (wallet.pending_savings_moves?.length ?? 0) > 0
    ) {
      done(userId, 'aborted_changed', `in use: saved ${saved}, holds ${activeHolds}, held ${wallet.held_kobo ?? 0}; settle those first`);
      continue;
    }
    const res = await models.wallet.updateOne(
      {
        _id: wallet._id,
        ledger_initialised_at: wallet.ledger_initialised_at,
        balance: wallet.balance,
        saved_kobo: { $in: [0, null] },
        held_kobo: { $in: [0, null] },
        'active_holds.0': { $exists: false },
        'pending_savings_moves.0': { $exists: false },
      },
      {
        $set: {
          master_balance: 0,
          master_synced_at: null,
          saved_kobo: 0,
          held_kobo: 0,
          owed_kobo: 0,
          active_holds: [],
          ledger_ops: [],
          ledger_initialised_at: null,
        },
      },
    );
    if (res.modifiedCount !== 1) {
      done(userId, 'aborted_changed', 'wallet changed while resetting');
      continue;
    }
    done(userId, 'applied', `balance left at ${wallet.balance}; run the report for this user`);
  }
  return results;
}

export interface CliIo {
  log: (s: string) => void;
  error: (s: string) => void;
  readFile: (path: string) => Promise<string>;
  writeFile: (path: string, text: string) => Promise<void>;
  connect: (mongoUrl: string) => Promise<Connection>;
  disconnect: () => Promise<void>;
  /** Built only for --report (needs SafeHaven credentials). */
  balanceReader: () => BalanceReader;
}

/**
 * The CLI. Returns the exit code. Refuses (before connecting) to touch a
 * production-looking database without --i-know-this-is-production, and
 * always prints the target's host and database first.
 */
export async function runCli(
  argv: string[],
  env: Record<string, string | undefined>,
  io: CliIo,
): Promise<number> {
  const flag = (name: string) =>
    argv.find((a) => a === name || a.startsWith(`${name}=`));
  const value = (name: string) => flag(name)?.split('=').slice(1).join('=') || undefined;
  if (flag('--help')) {
    io.log(
      'Usage: wallet-master-migration [--report] [--out=<file.csv>] [--user=<id>,...] [--limit=N] [--gap-ms=250]\n' +
        '       wallet-master-migration --apply --confirm=<reviewed-report.csv>\n' +
        `       add ${PRODUCTION_FLAG} to run against the production cluster`,
    );
    return 0;
  }
  const apply = Boolean(flag('--apply'));
  const reset = value('--reset-initialised')?.split(',').filter(Boolean);
  const mongoUrl = env.MONGO_URL;
  if (!mongoUrl) {
    io.error('MONGO_URL is required');
    return 2;
  }
  const target = describeTarget(mongoUrl);
  io.log(
    `Target: host ${target.hosts.join(', ') || '(none)'}, database ${target.database ?? '(default)'}; mode ${reset ? 'RESET' : apply ? 'APPLY' : 'report (read-only)'}`,
  );
  if (isProductionTarget(target, DEFAULT_PRODUCTION_HOSTS) && !flag(PRODUCTION_FLAG)) {
    io.error(
      `Refusing: this looks like the production database. Re-run with ${PRODUCTION_FLAG} if that is intended.`,
    );
    return 3;
  }
  // SafeHaven's client picks live vs sandbox from NODE_ENV. Production
  // wallets must be read from live SafeHaven, never the sandbox.
  if (isProductionTarget(target, DEFAULT_PRODUCTION_HOSTS) && !apply && !reset && env.NODE_ENV !== 'production') {
    io.error(
      `Refusing: production database but NODE_ENV is "${env.NODE_ENV ?? ''}", so SafeHaven would be the sandbox. Set NODE_ENV=production in the same command.`,
    );
    return 3;
  }

  let rows: ReportRow[] | null = null;
  if (apply) {
    const confirm = value('--confirm');
    if (!confirm) {
      io.error('--apply needs --confirm=<reviewed report.csv> (run --report first and review it)');
      return 2;
    }
    try {
      rows = parseCsv(await io.readFile(confirm));
    } catch (err) {
      io.error(`Cannot use ${confirm}: ${err instanceof Error ? err.message : String(err)}`);
      return 2;
    }
    io.log(`Applying ${rows.length} reviewed rows from ${confirm}`);
  }

  const connection = await io.connect(mongoUrl);
  try {
    const models = modelsFor(connection);
    if (reset) {
      const results = await resetInitialised(models, reset, { log: io.log });
      io.log(`Done: ${results.filter((r) => r.outcome === 'applied').length} reset, ${results.filter((r) => r.outcome !== 'applied').length} left alone`);
      return 0;
    }
    if (apply && rows) {
      const results = await applyReport(models, rows, { log: io.log });
      const by = (o: ApplyOutcome) => results.filter((r) => r.outcome === o).length;
      io.log(
        `Done: ${by('applied')} applied, ${by('aborted_changed') + by('aborted_no_wallet')} aborted, ${by('skipped_error') + by('skipped_initialised')} skipped`,
      );
      return 0;
    }
    const userIds = value('--user')?.split(',').filter(Boolean);
    const limit = value('--limit') ? Number(value('--limit')) : undefined;
    const gapMs = value('--gap-ms') ? Number(value('--gap-ms')) : 250;
    const report = await buildReport(models, io.balanceReader(), {
      gapMs,
      userIds,
      limit,
      log: io.log,
    });
    const out = value('--out') ?? `wallet-master-report-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
    await io.writeFile(out, toCsv(report));
    const changed = report.filter((r) => (r.difference_kobo ?? 0) !== 0).length;
    const errors = report.filter((r) => r.error).length;
    io.log(`Report: ${report.length} users, ${changed} with a different available balance, ${errors} unreadable. Written to ${out}`);
    return 0;
  } finally {
    await io.disconnect();
  }
}
