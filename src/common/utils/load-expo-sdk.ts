import { importEsmModule } from './import-esm';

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

let expoServerSdk: Promise<ExpoServerSdk> | undefined;

export function loadExpoServerSdk(): Promise<ExpoServerSdk> {
  expoServerSdk ??= importEsmModule<ExpoServerSdk>('expo-server-sdk');
  return expoServerSdk;
}
