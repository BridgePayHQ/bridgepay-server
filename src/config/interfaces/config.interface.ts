import { Document } from 'mongoose';

export type Environment = 'development' | 'staging' | 'production';
export type AuthMethod = 'Bearer Token' | 'API Key';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type FallbackStrategy = 'skipProvider' | 'failRequest';
export type CardType = 'VIRTUAL' | 'PHYSICAL';

export interface SystemSettings {
  environment: Environment;
  maintenanceMode: boolean;
  systemVersion: string;
  timezone: string;
  defaultCurrency: string;
  supportedCurrencies: string[];
  apiVersion: string;
  defaultProvider: string;
}

export interface ProviderFunction {
  endpoint: string;
  method: string;
  requiredFields: string[];
}

export interface Provider {
  name: string;
  baseUrl: string;
  authMethod: string;
  supportedFunctions: Record<string, ProviderFunction>;
  healthCheckEndpoint: string;
  supportedCurrencies: string[];
  cardTypes: CardType[];
  authToken?: string;
  tokenType?: string;
  tokenExpiresAt?: number;
  tokenGeneratedAt?: number;
  refreshToken?: string;
  authFlow?: {
    state: string;
    code_verifier?: string;
    code_challenge?: string;
    redirect_uri: string;
    scopes: string[];
    initiated_at: number;
    expires_at: number;
  };
}

export interface GlobalConfiguration {
  defaultTimeout: number;
  retryAttempts: number;
  logLevel: LogLevel;
  errorHandling: {
    fallbackStrategy: FallbackStrategy;
    notificationThreshold: number;
  };
}

export interface SecurityConfiguration {
  encryptionMethod: string;
  tokenRotation: {
    enabled: boolean;
    interval: string;
  };
  ipWhitelist: string[];
}

export interface ProviderHealthConfiguration {
  healthCheckInterval: number;
  successRateThreshold: {
    warning: number;
    critical: number;
  };
  responseTimeThreshold: {
    warning: number;
    critical: number;
  };
  automaticFailover: boolean;
  notificationChannels: ('email' | 'slack')[];
}

export interface BankTransferDetails {
  bankName: string;
  accountNumber: string;
  accountName: string;
  instructions: string;
  sortCode?: string;
  swiftCode?: string;
  iban?: string;
}

export interface SystemConfigurationData {
  systemSettings: SystemSettings;
  bankTransferDetails?: BankTransferDetails;
  providerFunctionPreferences: Record<string, string[]>;
  providers: Record<string, Provider>;
  globalConfiguration: GlobalConfiguration;
  securityConfiguration: SecurityConfiguration;
  providerHealthConfiguration: ProviderHealthConfiguration;
  lastModified: Date;
  modifiedBy: string;
  version: number;
}

export interface SystemConfiguration
  extends SystemConfigurationData, Document {}
