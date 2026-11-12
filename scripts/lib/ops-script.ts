/*
 * Shared setup for the one-off wallet scripts (legacy-held-check,
 * legacy-held-settle, wallet-statement-audit). Same guards as
 * wallet-master-migration.ts:
 *   - prints the target host and database first, never the credentials;
 *   - refuses a production-looking database without --i-know-this-is-production;
 *   - refuses to read SafeHaven for a production database unless
 *     NODE_ENV=production (otherwise the client would use the sandbox).
 * Nest's info logs are silenced so SafeHaven responses (BVN, NIN, email)
 * aren't printed to the terminal; warnings and errors still show.
 */
import * as dns from 'node:dns';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import mongoose from 'mongoose';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SafeHavenService } from '../../src/common/http/safehaven/safehaven.service';
import { SafeHavenAuthService } from '../../src/common/http/safehaven/safehaven-auth.service';
import {
  DEFAULT_PRODUCTION_HOSTS,
  PRODUCTION_FLAG,
  describeTarget,
  isProductionTarget,
  modelsFor,
  type MigrationModels,
} from '../../src/app/wallets/wallet-master-migration';

Logger.overrideLogger(['error', 'warn']);

const loadEnvFile = (process as unknown as { loadEnvFile?: (p: string) => void }).loadEnvFile;
if (typeof loadEnvFile === 'function') {
  try {
    loadEnvFile(path.resolve(__dirname, '..', '..', '.env'));
  } catch {
    // .env is optional when MONGO_URL comes from the shell.
  }
}

const argv = process.argv.slice(2);
export const flag = (name: string) => argv.some((a) => a === name || a.startsWith(`${name}=`));
export const value = (name: string) => {
  const hit = argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.split('=').slice(1).join('=') : undefined;
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
export const nairaToKobo = (n: unknown) => Math.round(Number(n ?? 0) * 100);
export const day = (d: Date) => d.toISOString().slice(0, 10);

export class Refused extends Error {}

export interface Opened {
  models: MigrationModels;
  connection: mongoose.Connection;
  safeHaven: SafeHavenService | null;
  close: () => Promise<void>;
}

export async function open(opts: { safeHaven: boolean }): Promise<Opened> {
  const env = process.env;
  const url = env.MONGO_URL;
  if (!url) throw new Refused('MONGO_URL is required');
  const target = describeTarget(url);
  const production = isProductionTarget(target, DEFAULT_PRODUCTION_HOSTS);
  console.log(
    `Target: host ${target.hosts.join(', ') || '(none)'}, database ${target.database ?? '(default)'}${production ? ' [PRODUCTION]' : ''}`,
  );
  if (production && !flag(PRODUCTION_FLAG)) {
    throw new Refused(`This looks like the production database. Re-run with ${PRODUCTION_FLAG} if that is intended.`);
  }
  if (opts.safeHaven && production && env.NODE_ENV !== 'production') {
    throw new Refused(
      `Production database but NODE_ENV is "${env.NODE_ENV ?? ''}", so SafeHaven would be the sandbox. Set NODE_ENV=production in the same command.`,
    );
  }
  if (url.startsWith('mongodb+srv://')) {
    dns.setServers(
      (env.MIGRATION_DNS_SERVERS || '1.1.1.1,8.8.8.8').split(',').map((s) => s.trim()).filter(Boolean),
    );
  }
  await mongoose.connect(url);
  let safeHaven: SafeHavenService | null = null;
  if (opts.safeHaven) {
    const config = { get: (k: string) => env[k] } as unknown as ConfigService;
    safeHaven = new SafeHavenService(config, new SafeHavenAuthService(config));
    console.log(`SafeHaven: ${env.NODE_ENV === 'production' ? 'LIVE' : 'sandbox'}`);
  }
  return {
    models: modelsFor(mongoose.connection),
    connection: mongoose.connection,
    safeHaven,
    close: () => mongoose.disconnect(),
  };
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

type Cell = string | number | boolean | null | undefined;

const cell = (v: Cell) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export async function writeCsv(file: string, columns: string[], rows: Record<string, Cell>[]) {
  const text = [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
  await fs.writeFile(file, text, 'utf8');
  console.log(`Wrote ${rows.length} rows to ${path.resolve(file)}`);
}

/** Parses a CSV with a header row (quoted cells, "" escapes, CRLF or LF). */
export async function readCsv(file: string): Promise<Record<string, string>[]> {
  const text = (await fs.readFile(file, 'utf8')).replace(/^﻿/, '');
  const records: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur);
      records.push(row);
      row = [];
      cur = '';
    } else cur += ch;
  }
  if (cur !== '' || row.length) {
    row.push(cur);
    records.push(row);
  }
  const [header, ...body] = records.filter((r) => r.some((c) => c.trim() !== ''));
  if (!header) throw new Error(`${file} is empty`);
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

/** Runs a script's main(), printing refusals plainly and exiting with a code. */
export function run(main: () => Promise<void>) {
  main().then(
    () => process.exit(0),
    (err) => {
      if (err instanceof Refused) {
        console.error(`Refusing: ${err.message}`);
        process.exit(3);
      }
      console.error(err);
      process.exit(1);
    },
  );
}
