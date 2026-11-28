import { BadRequestException } from '@nestjs/common';
import { SafeHavenResourceAbstract } from '../resource.abstract';

/** GET /accounts/:id/statement query. */
export interface StatementQuery {
  page: number;
  limit: number;
  fromDate?: string;
  toDate?: string;
  type?: 'Credit' | 'Debit';
}

/** One line of an account statement, as SafeHaven returns it. */
export interface StatementEntry {
  _id: string;
  type?: string;
  amount?: number;
  paymentReference?: string;
  sessionId?: string;
  narration?: string;
  transactionDate?: string;
  /** SafeHaven's charge on the line (naira), when it reports one. */
  fees?: number;
}

// ─── Request shapes ───────────────────────────────────────────────────────────

export interface CreateSubAccountInput {
  /** Full phone number in E.164 format, e.g. +2348012345678. Omit if not available. */
  phoneNumber?: string;
  emailAddress: string;
  /** Unique reference from your system (used for idempotency). */
  externalReference: string;
  identityType: 'BVN' | 'NIN' | 'vNIN' | 'BVNUSSD' | 'vID';
  /** Required for BVN, NIN, and BVNUSSD. */
  identityNumber?: string;
  /** Required for BVN, NIN, or vID — the `_id` from identity verification. */
  identityId?: string;
  /** OTP sent during identity initiation. Only needed when not using the separate validate step. */
  otp?: string;
  /** Webhook URL. Defaults to dashboard webhook if omitted. */
  callbackUrl?: string;
  /** Whether to auto-sweep incoming funds. Defaults to false. */
  autoSweep?: boolean;
  /**
   * CAC RC/BN number. Sending it makes this a corporate sub-account (the
   * endpoint is shared); requires `identityType: "vID"` with the identityId of
   * a director who completed identity verification.
   */
  companyRegistrationNumber?: string;
  /** Required when autoSweep is true. */
  autoSweepDetails?: {
    schedule: 'Instant';
    /** Destination account to sweep funds into. */
    accountNumber?: string;
  };
  /** SafeHaven IBS client ID (optional, injected by service if omitted). */
  ibs_client_id?: string;
}

// ─── Response shapes ──────────────────────────────────────────────────────────

/** Response returned by POST /accounts/v2/subaccount. */
export interface SubAccountResponse {
  _id?: string;
  accountNumber: string;
  accountName: string;
  accountType?: string;
  currencyCode?: string;
  bvn?: string;
  identityId?: string;
  accountBalance?: number;
  bookBalance?: number;
  isSubAccount?: boolean;
  externalReference?: string;
  callbackUrl?: string;
  subAccountDetails?: {
    _id?: string;
    firstName?: string;
    lastName?: string;
    emailAddress?: string;
    bvn?: string;
  };
  [key: string]: unknown;
}

/** Response returned by GET /accounts/{id}. */
export interface AccountRecord {
  _id: string;
  accountNumber: string;
  accountName: string;
  accountType?: string;
  currencyCode?: string;
  bvn?: string;
  accountBalance?: number;
  bookBalance?: number;
  status?: string;
  isSubAccount?: boolean;
  isDefault?: boolean;
  isDeleted?: boolean;
  canDebit?: boolean;
  canCredit?: boolean;
  client?: string;
  externalReference?: string;
  createdAt?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

/**
 * SafeHaven refused to open the account (it answered with a message and no
 * account, sometimes with HTTP 200). Nothing was created, and sending the
 * same details again gets the same answer.
 */
export class SafeHavenRefusedError extends BadRequestException {
  constructor(
    readonly providerMessage: string | null,
    readonly reply: unknown,
  ) {
    super(
      `SafeHaven refused to open the account: "${providerMessage ?? 'no reason given'}"`,
    );
  }
}

// ─── Resource ─────────────────────────────────────────────────────────────────

/**
 * SafeHaven Accounts resource.
 *
 * Endpoints:
 *  POST /accounts/v2/subaccount  — create individual virtual account
 *  GET  /accounts/{id}           — fetch a single account by SafeHaven _id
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
      const response = await this.client.post<
        { data?: SubAccountResponse } | SubAccountResponse
      >('/accounts/v2/subaccount', data);
      return this.processResponse<SubAccountResponse>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Create a corporate (organisation) sub-account. Same endpoint as the
   * individual one; SafeHaven treats the request as corporate because of
   * `companyRegistrationNumber`. Requires one director's validated identity.
   */
  async createCorporateSubAccount(
    data: CreateSubAccountInput & {
      companyRegistrationNumber: string;
      identityId: string;
    },
  ): Promise<SubAccountResponse> {
    try {
      const response = await this.client.post<
        { data?: SubAccountResponse } | SubAccountResponse
      >('/accounts/v2/subaccount', data);
      const payload = this.processResponse<SubAccountResponse>(response);
      if (payload && typeof payload === 'object' && payload.accountNumber) {
        return payload;
      }
      const envelope = response.data as { message?: unknown } | null;
      const message =
        typeof envelope?.message === 'string' ? envelope.message : null;
      // No account at all, only a message (SafeHaven sends refusals such as
      // "No director match provided details" with HTTP 200): nothing was
      // created, so this is a refusal, not a success.
      if (!payload || typeof payload !== 'object' || !payload._id) {
        throw new SafeHavenRefusedError(message, response.data);
      }
      // An account id but no number yet: hand it back with the reply.
      return {
        ...payload,
        providerMessage: message ?? undefined,
        safehavenReply: response.data,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * One page of the client's accounts (GET /accounts). Pages are 0-based,
   * at most 100 per page; isSubAccount=true lists sub-accounts only.
   * SafeHaven can't filter by externalReference.
   */
  async listAccounts(query: {
    page: number;
    limit: number;
    isSubAccount: boolean;
  }): Promise<{
    accounts: AccountRecord[];
    total: number | null;
    pages: number | null;
  }> {
    try {
      const response = await this.client.get<{
        data?: AccountRecord[];
        pagination?: { total?: number; pages?: number };
      }>('/accounts', { params: query });
      const body = response.data;
      return {
        accounts: Array.isArray(body?.data) ? body.data : [],
        total: body?.pagination?.total ?? null,
        pages: body?.pagination?.pages ?? null,
      };
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Fetch a SafeHaven account by its internal `_id`.
   * Use this to retrieve account balance, status, and details.
   */
  async getAccount(accountId: string): Promise<AccountRecord> {
    try {
      const response = await this.client.get<
        { data?: AccountRecord } | AccountRecord
      >(`/accounts/${accountId}`);
      return this.processResponse<AccountRecord>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * One page of an account's statement (newest first), optionally only
   * credits or debits and between two dates (YYYY-MM-DD). Used to confirm
   * a webhook's transaction with SafeHaven before acting on it.
   */
  async getStatement(
    accountId: string,
    query: StatementQuery,
  ): Promise<StatementEntry[]> {
    try {
      const response = await this.client.get<
        { data?: StatementEntry[] } | StatementEntry[]
      >(`/accounts/${accountId}/statement`, { params: query });
      const data = this.processResponse<
        StatementEntry[] | { docs?: StatementEntry[] }
      >(response);
      return Array.isArray(data) ? data : (data?.docs ?? []);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
