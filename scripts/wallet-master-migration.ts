/*
 * One-time move of consumer wallets onto the balance model
 * (WALLET_BALANCE_MODEL.md, "Migration runbook"). The logic, and its tests,
 * live in src/app/wallets/wallet-master-migration.ts.
 *
 * Report (default, READ-ONLY; reads each SafeHaven balance, 250 ms apart):
 *   npx ts-node -r tsconfig-paths/register --transpile-only scripts/wallet-master-migration.ts --report --out=report.csv
 * Apply exactly the users of a reviewed report (each guarded on its old balance):
 *   npx ts-node -r tsconfig-paths/register --transpile-only scripts/wallet-master-migration.ts --apply --confirm=report.csv
 *
 * Prints the target host and database before doing anything, and refuses a
 * production-looking database unless --i-know-this-is-production is given.
 * MONGO_URL comes from the shell or .env.
 */
import * as dns from 'node:dns';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import mongoose from 'mongoose';
import type { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { nairaToKobo } from '../src/common/utils/money.util';
import { SafeHavenService } from '../src/common/http/safehaven/safehaven.service';
import { SafeHavenAuthService } from '../src/common/http/safehaven/safehaven-auth.service';
import { runCli } from '../src/app/wallets/wallet-master-migration';

// Keep SafeHaven's raw responses (BVN, NIN, email) out of the terminal; warnings and errors still show.
Logger.overrideLogger(['error', 'warn']);

const loadEnvFile = (process as unknown as { loadEnvFile?: (p: string) => void }).loadEnvFile;
if (typeof loadEnvFile === 'function') {
  try {
    loadEnvFile(path.resolve(__dirname, '..', '.env'));
  } catch {
    // .env is optional when MONGO_URL comes from the shell.
  }
}

const env = process.env;

async function main(): Promise<number> {
  return runCli(process.argv.slice(2), env, {
    log: (s) => console.log(s),
    error: (s) => console.error(s),
    readFile: (p) => fs.readFile(p, 'utf8'),
    writeFile: (p, text) => fs.writeFile(p, text, 'utf8'),
    connect: async (url) => {
      if (url.startsWith('mongodb+srv://')) {
        dns.setServers(
          (env.MIGRATION_DNS_SERVERS || '1.1.1.1,8.8.8.8')
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        );
      }
      await mongoose.connect(url);
      return mongoose.connection;
    },
    disconnect: () => mongoose.disconnect(),
    balanceReader: () => {
      const config = { get: (k: string) => env[k] } as unknown as ConfigService;
      const safeHaven = new SafeHavenService(config, new SafeHavenAuthService(config));
      return async (safehavenId: string) => {
        const account = await safeHaven.accounts().getAccount(safehavenId);
        if (account?.accountBalance === undefined || account.accountBalance === null) {
          throw new Error('SafeHaven returned no accountBalance');
        }
        return nairaToKobo(account.accountBalance);
      };
    },
  });
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
