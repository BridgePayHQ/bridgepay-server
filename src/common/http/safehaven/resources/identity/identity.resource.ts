import { SafeHavenResourceAbstract } from '../resource.abstract';

// ─── Request shapes ───────────────────────────────────────────────────────────

export interface InitiateVerificationInput {
  /** Identity type to verify. */
  type: 'BVN' | 'NIN';
  /** The BVN or NIN number. */
  number: string;
  /** BridgePay's SafeHaven account number charged for the lookup. */
  debitAccountNumber: string;
  /**
   * Whether to process asynchronously. Must be explicitly sent as false
   * for SafeHaven to dispatch the OTP synchronously (required field per docs).
   */
  async: boolean;
  /** SafeHaven IBS client ID (optional, injected by service if omitted). */
  ibs_client_id?: string;
}

export interface ValidateVerificationInput {
  /** The `_id` returned from the initiate call. */
  identityId: string;
  /** Must match the type used in the initiate call. */
  type: 'BVN' | 'NIN';
  /** OTP SafeHaven sent to the identity's registered phone number. */
  otp: string;
  /** SafeHaven IBS client ID (optional, injected by service if omitted). */
  ibs_client_id?: string;
}

// ─── Response shape ───────────────────────────────────────────────────────────

/**
 * The identity record returned by both initiate and validate endpoints.
 * SafeHaven may return additional fields — the index signature captures them.
 */
export interface IdentityVerificationRecord {
  /** SafeHaven's internal record ID. Needed for validate + createSubAccount. */
  _id: string;
  /**
   * Overall status of the request. "SUCCESS" means the debit was charged
   * and the OTP was dispatched. Any other value (e.g. "FAILED") means the
   * debit did not go through and NO OTP was sent to the user's phone.
   */
  status?: string;
  /** Human-readable message from SafeHaven's debit processor. */
  debitMessage?: string;
  /**
   * Numeric code from SafeHaven's debit processor (200 = OK).
   * Note: SafeHaven uses the misspelling "debitResponsCode" (missing 'e') in their API.
   */
  debitResponsCode?: number | string;
  firstName?: string;
  middleName?: string;
  lastName?: string;
  /** Date of birth. Format varies (YYYY-MM-DD or DD-MM-YYYY). */
  dateOfBirth?: string;
  /** Phone number linked to the BVN/NIN (sandbox). */
  phoneNumber?: string;
  type?: string;
  // Address fields — BVN variants
  residentialAddress?: string;
  stateOfResidence?: string;
  lgaOfResidence?: string;
  // Address fields — NIN variants
  residenceAddressLine1?: string;
  residenceTown?: string;
  residenceStateName?: string;
  residenceLGAName?: string;
  /** Nested response data returned by SafeHaven's upstream provider (production). */
  providerResponse?: {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    dateOfBirth?: string;
    /** Sandbox environments use phoneNumber; production uses phoneNumber1/phoneNumber2. */
    phoneNumber?: string;
    phoneNumber1?: string;
    phoneNumber2?: string | null;
    // Address fields (may be nested in production)
    residentialAddress?: string;
    stateOfResidence?: string;
    lgaOfResidence?: string;
    residenceAddressLine1?: string;
    residenceTown?: string;
    residenceStateName?: string;
    residenceLGAName?: string;
  };
  [key: string]: unknown;
}

// ─── Resource ─────────────────────────────────────────────────────────────────

/**
 * SafeHaven Identity & Credit Check resource.
 *
 * Endpoints:
 *  POST /identity/v2/initiate  — trigger OTP to BVN/NIN phone
 *  POST /identity/v2/validate  — confirm OTP and retrieve identity data
 */
export class IdentityResource extends SafeHavenResourceAbstract {
  /**
   * Initiate identity verification.
   * SafeHaven looks up the BVN/NIN and sends an OTP to the linked phone.
   *
   * @returns Identity record containing `_id` (needed for subsequent calls).
   */
  async initiate(
    data: InitiateVerificationInput,
  ): Promise<IdentityVerificationRecord> {
    try {
      const response = await this.client.post<
        { data?: IdentityVerificationRecord } | IdentityVerificationRecord
      >('/identity/v2', data);
      return this.processResponse<IdentityVerificationRecord>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Validate identity verification OTP.
   * Returns the confirmed identity data (name, DOB, phone, address).
   *
   * @returns Verified identity record with personal details.
   */
  async validate(
    data: ValidateVerificationInput,
  ): Promise<IdentityVerificationRecord> {
    try {
      const response = await this.client.post<
        { data?: IdentityVerificationRecord } | IdentityVerificationRecord
      >('/identity/v2/validate', data);
      return this.processResponse<IdentityVerificationRecord>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }

  /**
   * Fetch a previously verified identity record by its SafeHaven ID.
   * Used for backfilling profile fields without re-running the OTP flow.
   */
  async getById(identityId: string): Promise<IdentityVerificationRecord> {
    try {
      const response = await this.client.get<
        { data?: IdentityVerificationRecord } | IdentityVerificationRecord
      >(`/identity/v2/${identityId}`);
      return this.processResponse<IdentityVerificationRecord>(response);
    } catch (error) {
      return this.handleError(error);
    }
  }
}
