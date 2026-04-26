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
      headers: {
        'Content-Type': 'application/json',
      },
    });

    this.setupInterceptors();
    this.logger.log(
      `SafeHaven client initialised (${isProd ? 'production' : 'sandbox'})`,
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

  // ─── Interceptors ─────────────────────────────────────────────────────────

  private setupInterceptors(): void {
    this.client.interceptors.request.use(
      async (config) => {
        const token = await this.authService.getAccessToken();
        config.headers.Authorization = `Bearer ${token}`;

        const isProd = this.configService.get<string>('NODE_ENV') === 'production';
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
          (await this.authService.getIbsClientId()) || explicitIbsClientId || configClientId;

        if (ibsClientId) {
          config.headers['ClientID'] = ibsClientId;

          // Also inject into the body for POST requests if missing, as required by v2 endpoints
          if (
            config.method?.toLowerCase() === 'post' &&
            config.data &&
            typeof config.data === 'object' &&
            !config.data.ibs_client_id
          ) {
            config.data.ibs_client_id = ibsClientId;
          }
        } else {
          this.logger.warn('SafeHaven request sent WITHOUT ClientId header — ibs_client_id could not be resolved');
        }

        this.logger.debug(
          `SafeHaven → ${config.method?.toUpperCase()} ${config.url} [ClientID: ${ibsClientId ?? 'MISSING'}]`,
        );
        return config;
      },
      (error: Error) => Promise.reject(error),
    );

    this.client.interceptors.response.use(
      (response) => {
        this.logger.debug(
          `SafeHaven ← ${response.status} ${response.config.url}`,
        );
        return response;
      },
      async (error: AxiosError<{ message?: string }>) => {
        const status = error.response?.status ?? 'N/A';
        const data = error.response?.data;
        const url = error.config?.url ?? 'unknown';
        const method = error.config?.method?.toUpperCase() ?? 'UNKNOWN';

        // SafeHaven returns 403 "Expired token" instead of 401 for expired tokens.
        // Force-refresh and retry the request exactly once.
        const isExpiredToken =
          status === HttpStatus.FORBIDDEN &&
          typeof data?.message === 'string' &&
          data.message.toLowerCase().includes('expired token');

        if (isExpiredToken && !error.config?.['_retry']) {
          this.logger.warn(
            `SafeHaven token expired on ${method} ${url} — refreshing and retrying`,
          );
          error.config!['_retry'] = true;
          const newToken = await this.authService.forceRefreshAccessToken();
          error.config!.headers['Authorization'] = `Bearer ${newToken}`;
          return this.client.request(error.config!);
        }

        this.logger.error(
          `SafeHaven error [${status}] on ${method} ${url}: ${error.message}`,
          data ? JSON.stringify(data) : undefined,
        );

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
