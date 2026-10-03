#!/usr/bin/env node
/**
 * Creates a demo organisation (e.g. for App Store review) through the real
 * merchant registration API, exactly as the app does: email code, director
 * identity (SafeHaven OTP), organisation details, then the 4-digit passcode.
 * Nothing is written to the database directly, so the organisation gets a
 * real SafeHaven account and passes the same checks as any other.
 *
 * Usage (Node 18+, no installs needed):
 *   node scripts/create-demo-merchant.mjs
 *   node scripts/create-demo-merchant.mjs --api http://localhost:3300/api/v1
 *
 * Afterwards: approve the organisation in the admin app (Organisations), then
 * fund it by bank transfer to the account number printed at the end.
 */
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

const argApi = process.argv.indexOf('--api');
const API = (
  argApi > -1 ? process.argv[argApi + 1] : 'https://api.bridgepay.com.ng/api/v1'
).replace(/\/$/, '');

const rl = readline.createInterface({ input, output });

async function ask(question, { fallback, test, hint } = {}) {
  for (;;) {
    const raw = (
      await rl.question(`${question}${fallback ? ` [${fallback}]` : ''}: `)
    ).trim();
    const value = raw || fallback || '';
    if (!test || test.test(value)) return value;
    console.log(`  ✗ ${hint ?? 'Not valid, try again.'}`);
  }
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
    const details = json.errors ? `\n  ${JSON.stringify(json.errors)}` : '';
    throw new Error(`${method} ${path} → ${res.status}: ${json.message ?? res.statusText}${details}`);
  }
  return json.data;
}

async function step(label, fn) {
  // A failed step can be retried without starting over (e.g. a mistyped code).
  for (;;) {
    try {
      const result = await fn();
      console.log(`  ✓ ${label}`);
      return result;
    } catch (err) {
      console.log(`  ✗ ${label}: ${err.message}`);
      const again = await ask('  Try this step again? (y/n)', { fallback: 'y' });
      if (!/^y/i.test(again)) throw err;
    }
  }
}

const OTP = { test: /^\d{6}$/, hint: '6 digits.' };

async function main() {
  console.log(`\nBridgePay demo organisation\nAPI: ${API}\n`);

  console.log('1. Sign-in details (these go into App Store Connect)');
  const email = await ask('  Email (a mailbox you can read)', {
    test: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    hint: 'An email address.',
  });
  const password = await ask('  Password (8+ chars, letters and digits)', {
    test: /^(?=.*[A-Za-z])(?=.*\d).{8,}$/,
    hint: 'At least 8 characters with a letter and a digit.',
  });
  const passcode = await ask('  Transaction passcode (4 digits)', {
    test: /^\d{4}$/,
    hint: '4 digits.',
  });

  console.log('\n2. Confirm the email');
  await step('Code sent', () =>
    call('POST', '/merchant/register/email-code', { email }),
  );
  const { sessionToken } = await step('Email confirmed', async () => {
    const otp = await ask('  Code from the email', OTP);
    return call('POST', '/merchant/register/verify-email', { email, otp });
  });

  console.log('\n3. Director identity (a real BVN/NIN; SafeHaven texts its phone)');
  const identityType = (
    await ask('  BVN or NIN', { fallback: 'BVN', test: /^(BVN|NIN)$/i })
  ).toUpperCase();
  await step('Identity code sent', async () => {
    const identityNumber = await ask(`  ${identityType} (11 digits)`, {
      test: /^\d{11}$/,
      hint: '11 digits.',
    });
    return call(
      'POST',
      '/merchant/register/identity',
      { identity_type: identityType, identity_number: identityNumber },
      sessionToken,
    );
  });
  const identity = await step('Identity confirmed', async () => {
    const otp = await ask('  Code texted to the BVN/NIN phone', OTP);
    return call('POST', '/merchant/register/identity/verify', { otp }, sessionToken);
  });
  console.log(`    Director: ${identity.firstName} ${identity.lastName}`);

  console.log('\n4. Organisation');
  const name = await ask('  Name', { fallback: 'BridgePay Demo Organisation' });
  const type = await ask('  Type (business or non_profit)', {
    fallback: 'non_profit',
    test: /^(business|non_profit)$/,
  });
  const typeDetail = await ask('  What it is, in a few words', {
    fallback: type === 'business' ? 'Demo shop' : 'Demo charity',
    test: /^.{2,60}$/,
    hint: '2 to 60 characters.',
  });
  const registrationNumber = await ask('  CAC number (RC or BN + 5–8 digits)', {
    test: /^(RC|BN)\d{5,8}$/i,
    hint: 'e.g. RC1234567',
  });
  const phone = await ask('  Contact phone', {
    fallback: identity.phone,
    test: /^(0\d{10}|\+234\d{10})$/,
    hint: 'e.g. 08106454127',
  });
  const a = identity.address ?? {};
  const address = {
    state: await ask('  State', { fallback: a.state || 'Lagos' }),
    lga: await ask('  LGA', { fallback: a.lga || 'Ikeja' }),
    city: await ask('  City', { fallback: a.city || 'Ikeja' }),
    street: await ask('  Street', { fallback: a.street, test: /^.{2,160}$/ }),
  };

  const created = await step('Organisation created', () =>
    call(
      'POST',
      '/merchant/register',
      {
        password,
        phone,
        organisation: {
          name,
          type,
          type_detail: typeDetail,
          registration_number: registrationNumber.toUpperCase(),
          address,
        },
      },
      sessionToken,
    ),
  );

  console.log('\n5. Transaction passcode');
  await step('Passcode set', () =>
    call('PUT', '/merchant/passcode', { new_pin: passcode }, created.accessToken),
  );

  // Proves the App Store sign-in works.
  await step('Signed in with the email and password', () =>
    call('POST', '/merchant/auth/login', { email, password }),
  );

  const m = created.merchant;
  console.log(`
Done.
  Organisation:   ${m.name} (${m.status})
  Account number: ${m.account_number ?? 'not provisioned yet (ops can retry)'}

For App Store Connect → App Review Information:
  User name: ${email}
  Password:  (the one you typed)
  Passcode:  (the 4 digits you typed) — put it in the Notes

Next:
  1. Admin app → Organisations → ${m.name} → Approve (with a settlement account).
  2. Fund it: transfer about ₦1,000 to ${m.account_number ?? 'its account number'} (Safe Haven MFB).
  3. Sign in on a phone and send a ₦50 transfer to check everything works.
`);
}

main()
  .catch((err) => {
    console.error(`\nStopped: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => rl.close());
