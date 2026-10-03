/**
 * Seeds an approved demo organisation and its owner login, e.g. for App
 * Store review. Writes the same records merchant registration does, without
 * the email code, the director's BVN check or a SafeHaven account: the demo
 * organisation can sign in and be looked around, but has no account number,
 * so it cannot receive or send real money.
 *
 * Runs inside the API container, which already has the database connection
 * (MONGO_URL) and the libraries. From Git Bash on your PC:
 *
 *   ssh root@SERVER "docker exec -i api node -" < scripts/seed-demo-merchant.js
 *
 * Optional, as -e flags on docker exec: DEMO_EMAIL (default
 * appreview@bridgepay.com.ng), DEMO_PASSWORD, DEMO_PASSCODE. Missing ones
 * are generated and printed once. Running it again for the same email
 * resets that login's password and passcode instead of creating another.
 */
const crypto = require('crypto');
const bcrypt = require('bcrypt');
// Through mongoose, which the API image always has.
const { MongoClient, ObjectId } = require('mongoose').mongo;

const BCRYPT_ROUNDS = 10;
const email = (process.env.DEMO_EMAIL || 'appreview@bridgepay.com.ng')
  .trim()
  .toLowerCase();
const password =
  process.env.DEMO_PASSWORD ||
  `Review${crypto.randomInt(1000, 9999)}${crypto.randomBytes(3).toString('hex')}`;
const passcode =
  process.env.DEMO_PASSCODE || String(crypto.randomInt(0, 10000)).padStart(4, '0');

if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(password)) {
  throw new Error('DEMO_PASSWORD needs 8+ characters with a letter and a digit.');
}
if (!/^\d{4}$/.test(passcode)) throw new Error('DEMO_PASSCODE must be 4 digits.');

async function main() {
  if (!process.env.MONGO_URL) throw new Error('MONGO_URL is not set.');
  const client = await MongoClient.connect(process.env.MONGO_URL);
  try {
    const db = client.db();
    const users = db.collection('merchant_users');
    const merchants = db.collection('merchants');
    const purposes = db.collection('merchant_purposes');
    const now = new Date();
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const pinHash = await bcrypt.hash(passcode, BCRYPT_ROUNDS);

    const existing = await users.findOne({ email });
    if (existing) {
      await users.updateOne(
        { _id: existing._id },
        {
          $set: {
            password: passwordHash,
            transaction_pin: pinHash,
            transaction_pin_attempts: 0,
            failed_login_attempts: 0,
            status: 'ACTIVE',
            is_deactivated: false,
            updated_at: now,
          },
          $unset: { login_locked_until: '' },
        },
      );
      report('Existing demo login reset', existing.merchant_id);
      return;
    }

    // A CAC-shaped number nobody else has, clearly not a real company's.
    let registrationNumber;
    do {
      registrationNumber = `RC9${String(crypto.randomInt(0, 10_000_000)).padStart(7, '0')}`;
    } while (await merchants.findOne({ registration_number: registrationNumber }));

    const merchantId = new ObjectId();
    const ownerId = new ObjectId();
    const phone = { phone_country_code: '+234', phone_number: '8000000000' };

    await users.insertOne({
      _id: ownerId,
      merchant_id: merchantId.toString(),
      email,
      password: passwordHash,
      firstname: 'App',
      lastname: 'Review',
      gender: null,
      phone,
      role: 'owner',
      roles: ['MERCHANT'],
      status: 'ACTIVE',
      is_deactivated: false,
      deleted_at: null,
      transaction_pin: pinHash,
      transaction_pin_attempts: 0,
      push_tokens: [],
      failed_login_attempts: 0,
      ip_addresses: [],
      created_at: now,
      updated_at: now,
    });
    await merchants.insertOne({
      _id: merchantId,
      name: 'BridgePay Demo (App Review)',
      type: 'non_profit',
      type_detail: 'Demo organisation',
      registration_number: registrationNumber,
      address: { state: 'Lagos', lga: 'Ikeja', city: 'Ikeja', street: 'BridgePay demo address' },
      email,
      phone,
      logo_url: null,
      status: 'ACTIVE',
      owner_id: ownerId.toString(),
      safehaven_id: null,
      account_number: null,
      account_name: null,
      bank: 'Safe Haven MFB',
      account_reference: null,
      settlement_account: null,
      push_notifications: true,
      approved_at: now,
      created_at: now,
      updated_at: now,
    });
    await purposes.insertOne({
      merchant_id: merchantId.toString(),
      name: 'General',
      icon: 'chart',
      color: 'purple',
      is_default: true,
      balance_kobo: 0,
      pending_moves: [],
      status: 'ACTIVE',
      deleted_at: null,
      created_at: now,
      updated_at: now,
    });
    report('Demo organisation created', merchantId.toString());
  } finally {
    await client.close();
  }
}

function report(what, merchantId) {
  console.log(`
${what} (organisation ${merchantId}).

  User name: ${email}
  Password:  ${password}
  Passcode:  ${passcode}

Put these in App Store Connect > App Review Information (the passcode in
the Notes). They are shown once; save them now.`);
}

main().catch((err) => {
  console.error(`Stopped: ${err.message}`);
  process.exitCode = 1;
});
