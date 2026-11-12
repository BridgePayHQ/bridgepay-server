/*
 * Idempotent migration for the legacy `fcmToken` -> `fcmTokens` transition.
 *
 * Dry run (default):  node scripts/migrate-mobile-push.js
 * Apply changes:       node scripts/migrate-mobile-push.js --apply
 */
const mongoose = require('mongoose');
const path = require('path');
const dns = require('node:dns');

// Plain Node scripts do not load Nest's ConfigModule, so explicitly load the
// server .env file. Existing shell-provided variables keep precedence.
if (typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(path.resolve(__dirname, '..', '.env'));
}

const apply = process.argv.includes('--apply');
const mongoUrl = process.env.MONGO_URL;

if (!mongoUrl) {
  throw new Error('MONGO_URL is required');
}

// Some Windows/network DNS configurations resolve Atlas SRV records through
// the OS but refuse Node's c-ares SRV query. Limit the workaround to this
// one-off script and allow an explicit override when needed.
if (mongoUrl.startsWith('mongodb+srv://')) {
  const dnsServers = (process.env.MIGRATION_DNS_SERVERS || '1.1.1.1,8.8.8.8')
    .split(',')
    .map((server) => server.trim())
    .filter(Boolean);
  dns.setServers(dnsServers);
}

function isExpoPushToken(value) {
  return typeof value === 'string' && /^(ExponentPushToken|ExpoPushToken)\[[^\]]+\]$/.test(value);
}

async function run() {
  await mongoose.connect(mongoUrl);
  const users = mongoose.connection.collection('users');
  const cursor = users.find({}, { projection: { fcmToken: 1, fcmTokens: 1, notification_preferences: 1 } });
  const stats = {
    scanned: 0,
    changed: 0,
    legacyTokensMigrated: 0,
    invalidTokensRemoved: 0,
    enabledWithTokens: 0,
    disabledWithoutTokens: 0,
  };

  for await (const user of cursor) {
    stats.scanned += 1;
    const candidates = [
      ...(Array.isArray(user.fcmTokens) ? user.fcmTokens : []),
      user.fcmToken,
    ];
    const validTokens = [...new Set(candidates.filter(isExpoPushToken))];
    const priorTokens = Array.isArray(user.fcmTokens) ? user.fcmTokens : [];
    stats.invalidTokensRemoved += candidates.filter((token) => token != null && !isExpoPushToken(token)).length;
    if (isExpoPushToken(user.fcmToken) && !priorTokens.includes(user.fcmToken)) {
      stats.legacyTokensMigrated += 1;
    }

    const mobilePushEnabled = validTokens.length > 0;
    if (mobilePushEnabled) stats.enabledWithTokens += 1;
    else stats.disabledWithoutTokens += 1;

    const needsChange =
      user.fcmToken !== undefined ||
      JSON.stringify(priorTokens) !== JSON.stringify(validTokens) ||
      user.notification_preferences?.mobile_push_enabled !== mobilePushEnabled;

    if (!needsChange) continue;
    stats.changed += 1;

    if (apply) {
      await users.updateOne(
        { _id: user._id },
        {
          $set: {
            fcmTokens: validTokens,
            'notification_preferences.mobile_push_enabled': mobilePushEnabled,
          },
          $unset: { fcmToken: '' },
        },
      );
    }
  }

  process.stdout.write(`${apply ? 'APPLIED' : 'DRY RUN'} ${JSON.stringify(stats, null, 2)}\n`);
  await mongoose.disconnect();
}

run().catch(async (error) => {
  process.stderr.write(`${error.stack || error}\n`);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
