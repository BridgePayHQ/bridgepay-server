/*
 * Backfill `transactions.fee_kobo` (whole kobo) from `transactions.fee` (naira).
 *
 * Idempotent: only touches rows where fee_kobo is missing. The original `fee`
 * field and the raw SafeHaven payloads (safehaven_request / safehaven_response,
 * safehaven audit logs) are left untouched.
 *
 * Dry run (default):  node scripts/backfill-fee-kobo.js
 * Apply changes:       node scripts/backfill-fee-kobo.js --apply
 *
 * Requires MongoDB 4.2+ (pipeline updates, $round).
 */
const mongoose = require('mongoose');
const path = require('path');
const dns = require('node:dns');

if (typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(path.resolve(__dirname, '..', '.env'));
  } catch {
    // .env is optional when MONGO_URL comes from the shell.
  }
}

const apply = process.argv.includes('--apply');
const mongoUrl = process.env.MONGO_URL;

if (!mongoUrl) {
  throw new Error('MONGO_URL is required');
}

if (mongoUrl.startsWith('mongodb+srv://')) {
  const dnsServers = (process.env.MIGRATION_DNS_SERVERS || '1.1.1.1,8.8.8.8')
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  dns.setServers(dnsServers);
}

const FEE_FIELDS = [
  'bridgepay_fee',
  'vat',
  'total_bridgepay',
  'safehaven_fee',
  'safehaven_vat',
  'safehaven_stamp_duty',
];

const toKoboExpr = (field) => ({
  $round: [
    {
      $multiply: [
        { $convert: { input: `$fee.${field}`, to: 'double', onError: 0, onNull: 0 } },
        100,
      ],
    },
    0,
  ],
});

async function run() {
  await mongoose.connect(mongoUrl);
  const transactions = mongoose.connection.collection('transactions');

  const filter = { fee_kobo: { $exists: false } };
  const pending = await transactions.countDocuments(filter);
  const total = await transactions.estimatedDocumentCount();
  console.log(`transactions: ${total} total, ${pending} missing fee_kobo`);

  const sample = await transactions
    .find(filter, { projection: { reference: 1, amount: 1, fee: 1 } })
    .limit(5)
    .toArray();
  for (const tx of sample) {
    const preview = {};
    for (const f of FEE_FIELDS) {
      preview[f] = Math.round(Number(tx.fee?.[f] ?? 0) * 100) || 0;
    }
    console.log(`  ${tx.reference}: fee=${JSON.stringify(tx.fee)} -> fee_kobo=${JSON.stringify(preview)}`);
  }

  if (!apply) {
    console.log('Dry run — re-run with --apply to write fee_kobo.');
    return;
  }

  const setFeeKobo = {};
  for (const f of FEE_FIELDS) setFeeKobo[f] = toKoboExpr(f);

  const result = await transactions.updateMany(filter, [{ $set: { fee_kobo: setFeeKobo } }]);
  console.log(`Updated ${result.modifiedCount} transactions.`);
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
