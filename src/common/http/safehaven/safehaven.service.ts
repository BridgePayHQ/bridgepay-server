import {
  Injectable,
  Logger,
  BadRequestException,
  HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { default as axios, AxiosInstance, AxiosError } from 'axios';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { IdentityResource } from './resources/identity/identity.resource';
import { AccountsResource } from './resources/accounts/accounts.resource';
import { TransfersResource } from './resources/transfers/transfers.resource';
import { VasResource } from './resources/vas/vas.resource';
import { VirtualAccountsResource } from './resources/virtual-accounts/virtual-accounts.resource';
import { SafeHavenAuthService } from './safehaven-auth.service';

/**
 * Central SafeHaven API client.
 *
 * Owns the Axios instance (authentication headers, request/response logging,
 * error normalisation) and exposes typed resource accessors:
 *
 *   safeHavenService.identity()  — identity verification (BVN / NIN)
 *   safeHavenService.accounts()  — sub-account creation & management
 */
@Injectable()
export class SafeHavenService {
  private readonly logger = new Logger(SafeHavenService.name);
  private readonly client: AxiosInstance;

  constructor(
    private readonly configService: ConfigService,
    private readonly authService: SafeHavenAuthService,
  ) {
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';

    const baseURL = isProd
      ? this.configService.get<string>('SAFEHAVEN_URL')
      : this.configService.get<string>('SAFEHAVEN_SANDBOX_URL');

    if (!baseURL) {
      throw new ProviderException(
        'SafeHaven API configuration is incomplete. Check SAFEHAVEN_URL.',
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'initialization',
        { missingBaseURL: !baseURL },
      );
    }

    this.client = axios.create({
      baseURL,
      timeout: 60000, // 60s timeout for NIP operations
      headers: {
        'Content-Type': 'application/json',
      },
    });

    this.setupInterceptors();
    this.logger.log(
      `SafeHaven client initialised (${isProd ? 'production' : 'sandbox'}) - timeout: 60s`,
    );
  }

  // ─── Resource accessors ────────────────────────────────────────────────────

  /** Identity verification (BVN / NIN initiate + validate). */
  identity(): IdentityResource {
    return new IdentityResource(this.client);
  }

  /** Sub-account creation and management. */
  accounts(): AccountsResource {
    return new AccountsResource(this.client);
  }

  /** External and Intra-bank transfers. */
  transfers(): TransfersResource {
    return new TransfersResource(this.client);
  }

  /** Electricity, airtime, data and cable TV. */
  vas(): VasResource {
    return new VasResource(this.client);
  }

  /** Temporary account numbers that settle into one of our accounts. */
  virtualAccounts(): VirtualAccountsResource {
    return new VirtualAccountsResource(this.client);
  }

  // ─── Interceptors ─────────────────────────────────────────────────────────

  private setupInterceptors(): void {
    this.client.interceptors.request.use(
      async (config) => {
        const token = await this.authService.getAccessToken();
        config.headers.Authorization = `Bearer ${token}`;

        const isProd =
          this.configService.get<string>('NODE_ENV') === 'production';
        const configClientId = isProd
          ? this.configService.get<string>('SAFEHAVEN_CLIENT_ID')
          : this.configService.get<string>('SAFEHAVEN_SANDBOX_CLIENT_ID');

        // Resolution order for ibs_client_id:
        //   1. Value returned by SafeHaven's token exchange response (most authoritative)
        //   2. Explicit SAFEHAVEN_IBS_CLIENT_ID / SAFEHAVEN_SANDBOX_IBS_CLIENT_ID env var
        //      (set this if SafeHaven doesn't return it in the token response)
        //   3. OAuth client_id as last-resort fallback (often wrong — avoid relying on this)
        const explicitIbsClientId = isProd
          ? this.configService.get<string>('SAFEHAVEN_IBS_CLIENT_ID')
          : this.configService.get<string>('SAFEHAVEN_SANDBOX_IBS_CLIENT_ID');
        const ibsClientId =
          (await this.authService.getIbsClientId()) ||
          explicitIbsClientId ||
          configClientId;

        if (ibsClientId) {
          config.headers['ClientID'] = ibsClientId;

          // Also inject into the body for POST requests if missing, as required by v2 endpoints
          const data = config.data as Record<string, any>;
          if (
            config.method?.toLowerCase() === 'post' &&
            data &&
            typeof data === 'object' &&
            !data.ibs_client_id
          ) {
            data.ibs_client_id = ibsClientId;
          }
        } else {
          this.logger.warn(
            'SafeHaven request sent WITHOUT ClientId header — ibs_client_id could not be resolved',
          );
        }

        const REDACTED_FIELDS = new Set([
          'otp',
          'number',
          'identityNumber',
          'debitAccountNumber',
          'accountNumber',
          'entityNumber',
          'meterNumber',
          'cardNumber',
          'phoneNumber',
        ]);
        const body = config.data
          ? Object.fromEntries(
              Object.entries(config.data as Record<string, unknown>).map(
                ([k, v]) => [k, REDACTED_FIELDS.has(k) ? '[REDACTED]' : v],
              ),
            )
          : undefined;

        this.logger.log(
          `SafeHaven → ${config.method?.toUpperCase()} ${config.url} — BODY: ${JSON.stringify(body ?? null)}`,
        );
        return config;
      },
      (error: Error) => Promise.reject(error),
    );

    this.client.interceptors.response.use(
      (response) => {
        // Name enquiries and bill answers carry names, addresses and tokens.
        const loggedBody = /\/transfers\/name-enquiry|\/vas\/(verify|pay|transaction)/.test(
          response.config.url ?? '',
        )
          ? '[REDACTED]'
          : JSON.stringify(response.data);
        this.logger.log(
          `SafeHaven ← ${response.status} ${response.config.method?.toUpperCase()} ${response.config.url} — RAW: ${loggedBody}`,
        );

        // SafeHaven occasionally returns HTTP 200/201 but with an internal error
        // statusCode in the payload (e.g. { "statusCode": 400, "message": "Invalid Account" }).
        // We must catch these and treat them as real errors.
        const body = response.data as {
          statusCode?: string | number;
          message?: string;
        };

        if (
          body &&
          body.statusCode &&
          !['200', '201', 200, 201].includes(body.statusCode)
        ) {
          if (!response.config['_probe']) {
            this.logger.warn(
              `SafeHaven returned internal error [${body.statusCode}] on ${response.config.method?.toUpperCase()} ${response.config.url}: ${body.message || 'No message'}`,
            );
          }
          throw new BadRequestException(
            body.message || 'SafeHaven rejected the request with an internal error',
          );
        }

        return response;
      },
      async (error: AxiosError<{ message?: string }>) => {
        const status = error.response?.status ?? 'N/A';
        const data = error.response?.data;
        const url = error.config?.url ?? 'unknown';
        const method = error.config?.method?.toUpperCase() ?? 'UNKNOWN';
        const isProbe = Boolean(error.config?.['_probe']);

        if (!isProbe) {
          this.logger.error(
            `SafeHaven ← ${status} ${method} ${url} — RAW: ${JSON.stringify(data ?? error.message)}`,
          );
        }

        // SafeHaven returns 403 "Expired token" instead of 401 for expired tokens.
        // Force-refresh and retry the request exactly once.
        const isExpiredToken =
          status === HttpStatus.FORBIDDEN &&
          typeof data?.message === 'string' &&
          data.message.toLowerCase().includes('expired token');

        // Handle expired token
        if (isExpiredToken && !error.config?.['_retryToken']) {
          this.logger.warn(
            `SafeHaven token expired on ${method} ${url} — refreshing and retrying`,
          );
          error.config!['_retryToken'] = true;
          const newToken = await this.authService.forceRefreshAccessToken();
          error.config!.headers['Authorization'] = `Bearer ${newToken}`;
          return this.client.request(error.config!);
        }

        // Handle transient upstream timeouts (504 Gateway Timeout, 408 Request Timeout, or Axios Timeout)
        const isTimeout =
          error.code === 'ECONNABORTED' ||
          error.message.toLowerCase().includes('timeout');
        const isTransientError =
          status === HttpStatus.GATEWAY_TIMEOUT ||
          status === HttpStatus.REQUEST_TIMEOUT ||
          isTimeout;

        // Only calls that move no money are re-sent. A timed-out POST
        // /transfers may have been accepted: re-sending it can pay twice, or
        // get "insufficient balance" back and make a paid transfer look
        // failed. The caller treats the timeout as an unknown outcome and
        // the status check settles it.
        const safeToRepeat =
          method === 'GET' ||
          /\/(transfers\/(tqs|name-enquiry)|vas\/verify)\/?$/.test(url);

        if (
          isTransientError &&
          safeToRepeat &&
          !isProbe &&
          !error.config?.['_retryTransient']
        ) {
          this.logger.warn(
            `SafeHaven transient error [${status}/${error.code ?? 'TIMEOUT'}] on ${method} ${url} — retrying once...`,
          );
          error.config!['_retryTransient'] = true;
          // Wait 1s before retrying transient errors
          await new Promise((resolve) => setTimeout(resolve, 1000));
          return this.client.request(error.config!);
        }

        if (!isProbe) {
          this.logger.error(
            `SafeHaven error [${status}] on ${method} ${url}: ${error.message}`,
            data ? JSON.stringify(data) : undefined,
          );
        }

        if (status === HttpStatus.BAD_REQUEST) {
          throw new BadRequestException(
            data?.message ?? 'SafeHaven rejected the request',
          );
        }

        if (
          status === HttpStatus.UNAUTHORIZED ||
          status === HttpStatus.FORBIDDEN
        ) {
          throw new ProviderException(
            'SafeHaven authentication failed',
            ErrorCodes.UNAUTHORIZED,
            'safehaven',
            url,
          );
        }

        if (status === HttpStatus.GATEWAY_TIMEOUT || isTimeout) {
          throw new ProviderException(
            `The payment network is currently unresponsive (${isTimeout ? 'Local Timeout' : 'Upstream Timeout'}). Please try again in a few moments.`,
            ErrorCodes.PROVIDER_ERROR,
            'safehaven',
            url,
            { originalError: error.message, details: data },
          );
        }

        throw new ProviderException(
          data?.message ?? 'SafeHaven API error',
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          url,
          { originalError: error.message, details: data },
        );
      },
    );
  }
}
