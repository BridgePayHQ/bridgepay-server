/**
 * Gives the App Store demo organisation a real SafeHaven account.
 *
 * The seeded demo (seed-demo-merchant.js) has no account number, because
 * SafeHaven only opens one after a director's BVN/NIN is verified. This
 * removes that seeded demo (only if it still has no account) and registers
 * it again through the API's own registration endpoints on this server, so
 * the identity check and the SafeHaven corporate account are done by the
 * real code. The email code is read from the database; the only thing typed
 * is the code SafeHaven texts to the phone on the BVN/NIN. Then the
 * organisation is approved and its passcode set.
 *
 * Copy it into the API container and run it there (it needs a terminal):
 *   scp scripts/provision-demo-merchant.js root@SERVER:/tmp/
 *   ssh -t root@SERVER "docker cp /tmp/provision-demo-merchant.js api:/app/provision-demo-merchant.js && \
 *     docker exec -it -e DEMO_IDENTITY_TYPE=NIN -e DEMO_IDENTITY_NUMBER=... -e DEMO_RC=RC1234567 \
 *     -e DEMO_PASSWORD=... -e DEMO_PASSCODE=1234 api node /app/provision-demo-merchant.js"
 */
const readline = require('readline/promises');
const { MongoClient, ObjectId } = require('mongoose').mongo;

const API = process.env.DEMO_API || 'http://127.0.0.1:3300/api/v1';
const email = (process.env.DEMO_EMAIL || 'appreview@bridgepay.com.ng').toLowerCase();
const identityType = (process.env.DEMO_IDENTITY_TYPE || 'NIN').toUpperCase();
const identityNumber = process.env.DEMO_IDENTITY_NUMBER || '';
const rc = (process.env.DEMO_RC || '').toUpperCase();
const password = process.env.DEMO_PASSWORD || '';
const passcode = process.env.DEMO_PASSCODE || '';
const orgName = process.env.DEMO_NAME || 'BridgePay Demo (App Review)';

function need(ok, message) {
  if (!ok) throw new Error(message);
}

async function call(method, path, body, token) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const details = json.errors ? ` ${JSON.stringify(json.errors)}` : '';
    throw new Error(`${path}: ${json.message || res.status}${details}`);
  }
  return json.data;
}

async function main() {
  need(/^(BVN|NIN)$/.test(identityType), 'DEMO_IDENTITY_TYPE must be BVN or NIN.');
  need(/^\d{11}$/.test(identityNumber), 'DEMO_IDENTITY_NUMBER must be 11 digits.');
  need(/^(RC|BN)\d{5,8}$/.test(rc), 'DEMO_RC must be RC or BN followed by 5-8 digits.');
  need(/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(password), 'DEMO_PASSWORD needs 8+ characters with a letter and a digit.');
  need(/^\d{4}$/.test(passcode), 'DEMO_PASSCODE must be 4 digits.');
  need(process.env.MONGO_URL, 'MONGO_URL is not set (run this inside the api container).');

  const client = await MongoClient.connect(process.env.MONGO_URL);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const db = client.db();
    const users = db.collection('merchant_users');
    const merchants = db.collection('merchants');

    // 1. Clear the seeded demo, never a real organisation with an account.
    const old = await users.findOne({ email });
    if (old) {
      const org = await merchants.findOne({ _id: new ObjectId(old.merchant_id) });
      need(!org || !org.account_number, `${email} already has an organisation with an account (${org && org.account_number}); nothing changed.`);
      await db.collection('merchant_purposes').deleteMany({ merchant_id: old.merchant_id });
      if (org) await merchants.deleteOne({ _id: org._id });
      await users.deleteOne({ _id: old._id });
      console.log('✓ Removed the seeded demo (it had no account)');
    }

    // 2. Email step: the code is read here instead of from the mailbox.
    await call('POST', '/merchant/register/email-code', { email });
    const session = await db.collection('registration_sessions').findOne({ email });
    need(session && session.email_otp, 'No email code was stored.');
    const { sessionToken } = await call('POST', '/merchant/register/verify-email', {
      email,
      otp: session.email_otp,
    });
    console.log('✓ Email confirmed');

    // 3. Identity: SafeHaven texts the phone on the BVN/NIN.
    const started = await call(
      'POST',
      '/merchant/register/identity',
      { identity_type: identityType, identity_number: identityNumber },
      sessionToken,
    );
    console.log(`✓ SafeHaven sent a code to the phone on this ${identityType}`);
    if (started && started.providerMessage) {
      console.log(`  SafeHaven says: ${started.providerMessage}`);
    }
    console.log('  No text? Press Ctrl+C and run this again in a few minutes to send a new code.');
    let identity;
    for (;;) {
      const otp = (await rl.question('  Code from the text message: ')).trim();
      try {
        identity = await call('POST', '/merchant/register/identity/verify', { otp }, sessionToken);
        break;
      } catch (err) {
        console.log(`  ✗ ${err.message}`);
      }
    }
    console.log(`✓ Identity confirmed: ${identity.firstName} ${identity.lastName}`);

    // 4. The organisation and its SafeHaven corporate account.
    const a = identity.address || {};
    const created = await call(
      'POST',
      '/merchant/register',
      {
        password,
        phone: identity.phone,
        organisation: {
          name: orgName,
          type: 'non_profit',
          type_detail: 'Demo organisation',
          registration_number: rc,
          address: {
            state: a.state || 'Lagos',
            lga: a.lga || 'Ikeja',
            city: a.city || 'Ikeja',
            street: a.street || 'BridgePay demo address',
          },
        },
      },
      sessionToken,
    );
    const m = created.merchant;
    console.log(`✓ Organisation created; account number: ${m.account_number || 'NOT PROVISIONED'}`);

    // 5. Approve it (no settlement account needed for transfers) and set the passcode.
    await merchants.updateOne(
      { _id: new ObjectId(m.id) },
      { $set: { status: 'ACTIVE', approved_at: new Date(), updated_at: new Date() } },
    );
    await call('PUT', '/merchant/passcode', { new_pin: passcode }, created.accessToken);
    console.log('✓ Approved and passcode set');

    console.log(`
Done.
  Organisation:   ${m.name}
  Account number: ${m.account_number || 'none: SafeHaven did not open the account (see the API logs)'}
  Sign in:        ${email} with the password you gave, passcode ${passcode}
`);
  } finally {
    rl.close();
    await client.close();
  }
}

main().catch((err) => {
  console.error(`Stopped: ${err.message}`);
  process.exitCode = 1;
});
