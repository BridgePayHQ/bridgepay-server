import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import * as crypto from 'crypto';

interface SafeHavenTokenResponse {
  access_token: string;
  expires_in: number;
  ibs_client_id?: string;
}

/**
 * Handles the OAuth 2.0 Client Assertion flow for SafeHaven.
 * Automatically generates JWT assertions and exchanges them for Access Tokens.
 *
 * Note: Uses native `node:crypto` for signing to allow 1024-bit keys
 * recommended by SafeHaven, which bypasses the 2048-bit restriction
 * in the jsonwebtoken library.
 */
@Injectable()
export class SafeHavenAuthService {
  private readonly logger = new Logger(SafeHavenAuthService.name);
  private accessToken: string | null = null;
  private ibsClientId: string | null = null;
  private tokenExpiry: number | null = null;

  constructor(private readonly configService: ConfigService) {}

  /**
   * Returns a valid Access Token, refreshing it if necessary.
   */
  async getAccessToken(): Promise<string> {
    // If token is still valid (with 30s buffer), return it
    if (
      this.accessToken &&
      this.tokenExpiry &&
      Date.now() < this.tokenExpiry - 30000
    ) {
      return this.accessToken;
    }

    return this.refreshAccessToken();
  }

  /**
   * Forces an immediate token refresh, bypassing the validity cache.
   * Use this after receiving a 403 "Expired token" response.
   */
  async forceRefreshAccessToken(): Promise<string> {
    this.accessToken = null;
    this.ibsClientId = null;
    this.tokenExpiry = null;
    return this.refreshAccessToken();
  }

  /**
   * Returns the IBS Client ID associated with the current session.
   * This is returned by SafeHaven during the token exchange.
   */
  async getIbsClientId(): Promise<string | null> {
    if (!this.accessToken) {
      await this.getAccessToken();
    }
    return this.ibsClientId;
  }

  /**
   * Forces a token refresh by performing the Client Credentials flow.
   */
  private async refreshAccessToken(): Promise<string> {
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';

    const baseURL = isProd
      ? this.configService.get<string>('SAFEHAVEN_URL')
      : this.configService.get<string>('SAFEHAVEN_SANDBOX_URL');

    const clientId = isProd
      ? this.configService.get<string>('SAFEHAVEN_CLIENT_ID')
      : this.configService.get<string>('SAFEHAVEN_SANDBOX_CLIENT_ID');

    const privateKey = isProd
      ? this.configService.get<string>('SAFEHAVEN_OAUTH_CLIENT_PRIVATE_KEY')
      : this.configService.get<string>(
          'SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PRIVATE_KEY',
        );

    if (!baseURL || !clientId || !privateKey) {
      this.logger.error('SafeHaven OAuth configuration is incomplete in .env');
      throw new Error('SafeHaven OAuth configuration is incomplete.');
    }

    const assertion = this.generateClientAssertion(
      clientId,
      privateKey,
      baseURL.replace(/\/$/, ''), // Remove trailing slash if present
    );

    try {
      const response = await axios.post<SafeHavenTokenResponse>(
        `${baseURL.replace(/\/$/, '')}/oauth2/token`,
        new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_assertion_type:
            'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
          client_assertion: assertion,
        }).toString(),
        {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        },
      );

      this.accessToken = response.data.access_token;
      this.ibsClientId = response.data.ibs_client_id || null;
      // expires_in is typically in seconds
      this.tokenExpiry = Date.now() + response.data.expires_in * 1000;

      this.logger.log('SafeHaven access token refreshed successfully.');
      if (this.ibsClientId) {
        this.logger.log(`SafeHaven ibs_client_id from token response: ${this.ibsClientId}`);
      } else {
        this.logger.warn(
          'SafeHaven token response did NOT include ibs_client_id — will fall back to env config. ' +
          'Check SAFEHAVEN_IBS_CLIENT_ID in your .env if the ClientId header is being rejected.',
        );
      }
      return this.accessToken;
    } catch (error: unknown) {
      if (axios.isAxiosError(error)) {
        const errorData = error.response?.data as unknown;
        this.logger.error(
          'Failed to refresh SafeHaven access token',
          errorData ? JSON.stringify(errorData) : error.message,
        );
      } else if (error instanceof Error) {
        this.logger.error(
          'Failed to refresh SafeHaven access token',
          error.message,
        );
      }
      throw error;
    }
  }

  /**
   * Generates a signed JWT for the Client Assertion using native crypto.
   * This allows the use of 1024-bit keys.
   */
  private generateClientAssertion(
    clientId: string,
    privateKey: string,
    audience: string,
  ): string {
    const header = { alg: 'RS256', typ: 'JWT' };
    const now = Math.floor(Date.now() / 1000);
    const payload = {
      iss: 'bridgepay.com.ng',
      sub: clientId,
      aud: audience,
      iat: now,
      exp: now + 600, // 10 minutes validity for the assertion itself
    };

    const encodedHeader = Buffer.from(JSON.stringify(header)).toString(
      'base64url',
    );
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
      'base64url',
    );

    // Clean the private key: trim whitespace, strip outer quotes, and replace escaped newlines
    const formattedKey = privateKey
      .trim()
      .replace(/^["']|["']$/g, '')
      .replace(/\\n/g, '\n');

    const firstChars = formattedKey.substring(0, 30);
    const lastChars = formattedKey.substring(Math.max(0, formattedKey.length - 30));
    this.logger.log(
      `[DIAGNOSTIC] Signing client assertion - Key Length: ${formattedKey.length}, ` +
      `Starts with: ${JSON.stringify(firstChars)}, Ends with: ${JSON.stringify(lastChars)}`
    );

    try {
      const signer = crypto.createSign('RSA-SHA256');
      signer.update(`${encodedHeader}.${encodedPayload}`);
      const signature = signer.sign(formattedKey, 'base64url');
      return `${encodedHeader}.${encodedPayload}.${signature}`;
    } catch (error) {
      this.logger.error(
        `Failed to sign client assertion. Key check: length=${formattedKey.length}, ` +
        `startsWith=${JSON.stringify(firstChars)}, ` +
        `error=${error instanceof Error ? error.message : String(error)}`
      );
      throw error;
    }
  }
}
