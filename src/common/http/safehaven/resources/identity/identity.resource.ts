import { SafeHavenResourceAbstract } from '../resource.abstract';

// ─── Request shapes ───────────────────────────────────────────────────────────

export interface InitiateVerificationInput {
  /** Identity type to verify. */
  type: 'BVN' | 'NIN';
  /** The BVN or NIN number. */
  number: string;
  /** BridgePay's SafeHaven account number charged for the lookup. */
  debitAccountNumber: string;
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
  firstName?: string;
  middleName?: string;
  lastName?: string;
  /** Date of birth. Format varies (YYYY-MM-DD or DD-MM-YYYY). */
  dateOfBirth?: string;
  /** Phone number linked to the BVN/NIN. */
  phoneNumber?: string;
  type?: string;
  /** Nested response data, especially in sandbox/v2 environments. */
  providerResponse?: {
    firstName?: string;
    middleName?: string;
    lastName?: string;
    dateOfBirth?: string;
    phoneNumber?: string;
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
   * Returns the confirmed identity data (name, DOB, phone).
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
}
