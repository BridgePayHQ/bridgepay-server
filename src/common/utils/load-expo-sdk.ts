interface ExpoPushMessage {
  to: string | string[];
  data?: Record<string, unknown>;
  title?: string;
  body?: string;
  sound?: string | null;
  channelId?: string;
  priority?: 'default' | 'normal' | 'high';
}

interface ExpoPushSuccessTicket {
  status: 'ok';
  id: string;
}

interface ExpoPushErrorResult {
  status: 'error';
  message: string;
  details?: {
    error?:
      | 'DeveloperError'
      | 'DeviceNotRegistered'
      | 'ExpoError'
      | 'InvalidCredentials'
      | 'MessageRateExceeded'
      | 'MessageTooBig'
      | 'ProviderError';
  };
}

type ExpoPushTicket = ExpoPushSuccessTicket | ExpoPushErrorResult;

interface ExpoPushSuccessReceipt {
  status: 'ok';
}

type ExpoPushReceipt = ExpoPushSuccessReceipt | ExpoPushErrorResult;

interface ExpoClient {
  chunkPushNotifications(messages: ExpoPushMessage[]): ExpoPushMessage[][];
  sendPushNotificationsAsync(
    messages: ExpoPushMessage[],
  ): Promise<ExpoPushTicket[]>;
  chunkPushNotificationReceiptIds(receiptIds: string[]): string[][];
  getPushNotificationReceiptsAsync(
    receiptIds: string[],
  ): Promise<Record<string, ExpoPushReceipt>>;
}

interface ExpoConstructor {
  new (): ExpoClient;
  isExpoPushToken(token: unknown): token is string;
}

interface ExpoServerSdk {
  Expo: ExpoConstructor;
  default: ExpoConstructor;
}

// TypeScript and Nest's Webpack build both rewrite a normal dynamic import in
// CommonJS sources into require(). Constructing it at runtime keeps the native
// Node import() boundary required by expo-server-sdk v6.
// eslint-disable-next-line @typescript-eslint/no-implied-eval -- required to preserve native import() through the CommonJS Webpack build
const importEsm = new Function(
  'specifier',
  'return import(specifier);',
) as (specifier: string) => Promise<ExpoServerSdk>;

let expoServerSdk: Promise<ExpoServerSdk> | undefined;

export function loadExpoServerSdk(): Promise<ExpoServerSdk> {
  expoServerSdk ??= importEsm('expo-server-sdk');
  return expoServerSdk;
}
