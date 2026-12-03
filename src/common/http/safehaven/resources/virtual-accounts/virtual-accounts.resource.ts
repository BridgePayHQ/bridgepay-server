import { AxiosRequestConfig } from 'axios';
import { SafeHavenResourceAbstract } from '../resource.abstract';

export interface CreateVirtualAccountInput {
  /** Seconds until the account stops taking payments. */
  validFor: number;
  /** Where SafeHaven sends `virtualAccount.transfer`; must be https. */
  callbackUrl: string;
  /** One of our own accounts: SafeHaven refuses a sub-account here. */
  settlementAccount: { bankCode: string; accountNumber: string };
  amountControl: 'Fixed' | 'UnderPayment' | 'OverPayment';
  /** Whole naira. */
  amount: number;
  /** Ours; comes back on the transfer. Unique per account. */
  externalReference: string;
  metadata?: Record<string, string>;
}

export interface VirtualAccount {
  _id: string;
  bankCode?: string;
  accountNumber: string;
  accountName?: string;
  amount?: number;
  expiryDate?: string;
  externalReference?: string;
  status?: string;
}

/**
 * SafeHaven virtual accounts: an account number that lives for a set time
 * and settles what it receives into one of our accounts.
 *
 *  POST   /virtual-accounts                  create
 *  GET    /virtual-accounts/:id/transaction  the transfer it received
 *  DELETE /virtual-accounts/:id              stop it taking payments
 *
 * Shapes verified against the sandbox and production, 3 Dec 2026.
 */
export class VirtualAccountsResource extends SafeHavenResourceAbstract {
  async create(input: CreateVirtualAccountInput): Promise<VirtualAccount> {
    try {
      const response = await this.client.post<{ data?: VirtualAccount }>(
        '/virtual-accounts',
        input,
      );
      return this.processResponse<VirtualAccount>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * The transfer received on an account. SafeHaven answers 400 "No
   * transaction found." until there is one, which is the usual case while
   * a payer is still at their bank: asked as a probe, so it isn't logged
   * as an error each time.
   */
  async transaction<T = unknown>(virtualAccountId: string): Promise<T> {
    const config: AxiosRequestConfig & { _probe?: boolean } = { _probe: true };
    try {
      const response = await this.client.get<{ data?: T }>(
        `/virtual-accounts/${encodeURIComponent(virtualAccountId)}/transaction`,
        config,
      );
      return this.processResponse<T>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  async remove(virtualAccountId: string): Promise<void> {
    try {
      await this.client.delete(
        `/virtual-accounts/${encodeURIComponent(virtualAccountId)}`,
      );
    } catch (error) {
      return this.handleError(error);
    }
  }
}
