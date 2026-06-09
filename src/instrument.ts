import * as Sentry from "@sentry/nestjs";
import { nodeProfilingIntegration } from "@sentry/profiling-node";

Sentry.init({
  dsn: "https://8a47de997e985d9dd3aac3b29496db61@o4511535948627968.ingest.de.sentry.io/4511535951249488",
  integrations: [
    nodeProfilingIntegration(),
  ],

  // Only enable Sentry on production
  enabled: process.env.NODE_ENV === 'production',
  environment: process.env.NODE_ENV || 'development',

  // Send structured logs to Sentry
  enableLogs: true,
  // Tracing
  tracesSampleRate: 1.0, //  Capture 100% of the transactions
  // Set sampling rate for profiling - this is evaluated only once per SDK.init call
  profileSessionSampleRate: 1.0,
  // Trace lifecycle automatically enables profiling during active traces
  profileLifecycle: 'trace',
  // To disable sending user data, uncomment the line below. For more info visit:
  // https://docs.sentry.io/platforms/javascript/guides/node/configuration/options/#dataCollection
  // dataCollection: { userInfo: false },
});

// Profiling happens automatically after setting it up with `Sentry.init()`.
// All spans (unless those discarded by sampling) will have profiling data attached to them.
Sentry.startSpan({
  name: "BridgePay Server Init",
}, () => {
  // The code executed here will be profiled
});
