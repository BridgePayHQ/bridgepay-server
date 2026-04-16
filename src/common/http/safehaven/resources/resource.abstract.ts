import { AxiosInstance, AxiosResponse } from 'axios';

/**
 * Base class for all SafeHaven API resource classes.
 *
 * Each resource (Identity, Accounts, Transfers, etc.) extends this class
 * and receives a pre-configured Axios instance from SafeHavenService.
 *
 * Error handling is centralised in SafeHavenService interceptors, so
 * resource methods only need to handle the happy path and re-throw errors.
 */
export abstract class SafeHavenResourceAbstract {
  constructor(protected readonly client: AxiosInstance) {}

  /**
   * Unwrap SafeHaven's standard `{ statusCode, message, data }` envelope.
   * Falls back to the raw response body if the envelope is absent.
   */
  protected processResponse<T>(response: AxiosResponse<{ data?: T } | T>): T {
    const data = response.data;
    if (data && typeof data === 'object' && 'data' in data) {
      return data.data as T;
    }
    return data as T;
  }

  /**
   * Re-throw any error that escaped the Axios interceptors.
   * The `context` param is for logging only — interceptors emit the details.
   */
  protected handleError(
    error: unknown,
  ): never {
    throw error;
  }
}
