/*
 * Backfill the recipient's details on book-transfer credits (BPT-CR-…).
 *
 * Until the fix in transfer-settlement.service.ts (creditBookRecipient), the
 * recipient's credit record carried only the sender's details, so the
 * recipient's receipt showed "BridgePay User" and the sender's account number
 * as the recipient. This copies the recipient's name and account number from
 * the sender's debit (BPT-DR-…, meta.original_reference), where
 * meta.account_number is the recipient's account.
 *
 * Idempotent: only touches credits without meta.recipient_account_number.
 * Changes nothing else on the record.
 *
 * Dry run (default):  node scripts/backfill-book-credit-recipients.js
 * Apply changes:       node scripts/backfill-book-credit-recipients.js --apply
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

async function main() {
  await mongoose.connect(mongoUrl);
  const transactions = mongoose.connection.db.collection('transactions');

  const credits = transactions.find(
    {
      mode: 'CREDIT',
      'meta.credit_source': 'book_transfer',
      'meta.recipient_account_number': { $in: [null, ''] },
    },
    { projection: { reference: 1, 'meta.original_reference': 1 } },
  );

  let found = 0;
  let fixable = 0;
  let missingDebit = 0;
  const ops = [];

  for await (const credit of credits) {
    found += 1;
    const debitRef =
      credit.meta?.original_reference ||
      String(credit.reference).replace('BPT-CR-', 'BPT-DR-');
    const debit = await transactions.findOne(
      { reference: debitRef, mode: 'DEBIT' },
      { projection: { 'meta.recipient_name': 1, 'meta.account_number': 1 } },
    );
    if (!debit?.meta?.account_number) {
      missingDebit += 1;
      console.warn(`No debit with a recipient account for ${credit.reference} (${debitRef})`);
      continue;
    }
    fixable += 1;
    ops.push({
      updateOne: {
        filter: { _id: credit._id },
        update: {
          $set: {
            'meta.recipient_name': debit.meta.recipient_name || 'BridgePay User',
            'meta.recipient_account_number': debit.meta.account_number,
            'meta.recipient_bank_name': 'BridgePay',
          },
        },
      },
    });
  }

  console.log(
    `Book-transfer credits missing recipient details: ${found}; fixable: ${fixable}; no matching debit: ${missingDebit}`,
  );

  if (!apply) {
    console.log('Dry run: nothing changed. Re-run with --apply to update.');
  } else if (ops.length > 0) {
    const res = await transactions.bulkWrite(ops, { ordered: false });
    console.log(`Updated ${res.modifiedCount} credit(s).`);
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
