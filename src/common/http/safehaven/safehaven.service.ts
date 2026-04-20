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
    const isProd = process.env.NODE_ENV !== 'development';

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

  // ─── Interceptors ─────────────────────────────────────────────────────────

  private setupInterceptors(): void {
    this.client.interceptors.request.use(
      async (config) => {
        const token = await this.authService.getAccessToken();
        config.headers.Authorization = `Bearer ${token}`;

        const isProd = process.env.NODE_ENV !== 'development';
        const clientId = isProd
          ? this.configService.get<string>('SAFEHAVEN_CLIENT_ID')
          : this.configService.get<string>('SAFEHAVEN_SANDBOX_CLIENT_ID');

        if (clientId) {
          config.headers['ClientID'] = clientId;
        }

        this.logger.debug(
          `SafeHaven → ${config.method?.toUpperCase()} ${config.url}`,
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
      (error: AxiosError<{ message?: string }>) => {
        const status = error.response?.status ?? 'N/A';
        const data = error.response?.data;
        const url = error.config?.url ?? 'unknown';
        const method = error.config?.method?.toUpperCase() ?? 'UNKNOWN';

        this.logger.error(
          `SafeHaven error [${status}] on ${method} ${url}: ${error.message}`,
          data ? JSON.stringify(data) : undefined,
        );

        if (status === HttpStatus.BAD_REQUEST) {
          throw new BadRequestException(
            data?.message ?? 'SafeHaven rejected the request',
          );
        }

        if (status === HttpStatus.UNAUTHORIZED) {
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
