import { SafeHavenResourceAbstract } from '../resource.abstract';

// ─── Request shapes ───────────────────────────────────────────────────────────

export interface CreateSubAccountInput {
  /** Full phone number including country code, e.g. +2348012345678. */
  phoneNumber: string;
  emailAddress: string;
  /** Unique reference from your system (used for idempotency). */
  externalReference: string;
  identityType: 'BVN' | 'NIN' | 'vNIN' | 'BVNUSSD' | 'vID';
  /** Required for BVN, NIN, BVNUSSD. */
  identityNumber?: string;
  /** Required for BVN/NIN — the `_id` from identity verification. */
  identityId?: string;
  /** Webhook URL. Defaults to dashboard webhook if omitted. */
  callbackUrl?: string;
  autoSweep?: boolean;
  /** SafeHaven IBS client ID (optional, injected by service if omitted). */
  ibs_client_id?: string;
}

// ─── Response shape ───────────────────────────────────────────────────────────

export interface SubAccountResponse {
  _id?: string;
  accountNumber: string;
  accountName: string;
  bankCode?: string;
  bankName?: string;
  [key: string]: unknown;
}

// ─── Resource ─────────────────────────────────────────────────────────────────

/**
 * SafeHaven Accounts resource.
 *
 * Relevant endpoint for registration:
 *  POST /accounts/v2/subaccount — create individual virtual account
 */
export class AccountsResource extends SafeHavenResourceAbstract {
  /**
   * Create an individual (personal) sub-account with a virtual account number.
   * Requires prior identity verification via IdentityResource.
   */
  async createSubAccount(
    data: CreateSubAccountInput,
  ): Promise<SubAccountResponse> {
    try {
      const response = await this.client.post<{ data?: SubAccountResponse } | SubAccountResponse>('/accounts/v2/subaccount', data);
      return this.processResponse<SubAccountResponse>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
