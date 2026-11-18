import type { AxiosRequestConfig } from 'axios';
import { SafeHavenResourceAbstract } from '../resource.abstract';

export interface RawBank {
  _id: string;
  name: string;
  alias: string[];
  routingKey: string;
  logoImage: string | null;
  bankCode: string;
  categoryId: string;
  nubanCode: string | null;
}

export type Bank = Omit<
  RawBank,
  'alias' | 'routingKey' | 'logoImage' | 'categoryId' | 'nubanCode'
> & {
  code: string;
  nubanCode?: string | null;
};

export interface NameEnquiryRequest {
  bankCode: string;
  accountNumber: string;
}

export interface NameEnquiryOptions {
  timeoutMs?: number;
  /** A speculative check: failures are expected, so don't retry or alert. */
  probe?: boolean;
}

export interface NameEnquiryResponse {
  statusCode: string;
  accountNumber: string;
  accountName: string;
  bankCode: string;
  sessionId: string;
}

export interface TransferRequest {
  nameEnquiryReference: string;
  debitAccountNumber: string;
  beneficiaryBankCode: string;
  beneficiaryAccountNumber: string;
  beneficiaryAccountName: string;
  amount: number;
  narration: string;
  paymentReference: string;
  saveBeneficiary: boolean;
  ibs_client_id?: string;
}

export interface TransferResponse {
  statusCode: string;
  message: string;
  reference: string;
  status: 'Pending' | 'Completed' | 'Failed';
  /** Present on transfer responses; the key for `getStatus` (TQS). */
  sessionId?: string;
  /** NIP response code; what the status query (TQS) answers with ("00" = approved). */
  responseCode?: string;
  responseMessage?: string;
}

export class TransfersResource extends SafeHavenResourceAbstract {
  /**
   * Get list of all supported banks
   */
  async getBanks(): Promise<Bank[]> {
    const response = await this.client.get<RawBank[]>('/transfers/banks');
    const data = this.processResponse<RawBank[]>(response);

    // Map raw data to clean format (omit bulky fields)
    return data.map((bank) => ({
      _id: bank._id,
      name: bank.name,
      bankCode: bank.bankCode, // Keeping both for compatibility if needed
      code: bank.bankCode,
      nubanCode: bank.nubanCode,
    }));
  }

  /**
   * Perform name enquiry to resolve account details
   */
  async nameEnquiry(
    payload: NameEnquiryRequest,
    options: NameEnquiryOptions = {},
  ): Promise<NameEnquiryResponse> {
    const config: AxiosRequestConfig & { _probe?: boolean } = {
      ...(options.timeoutMs ? { timeout: options.timeoutMs } : {}),
      ...(options.probe ? { _probe: true } : {}),
    };
    const response = await this.client.post<NameEnquiryResponse>(
      '/transfers/name-enquiry',
      payload,
      config,
    );
    return this.processResponse<NameEnquiryResponse>(response);
  }

  /**
   * Execute a transfer (NIP or Intra-bank)
   */
  async transfer(payload: TransferRequest): Promise<TransferResponse> {
    const response = await this.client.post<TransferResponse>(
      '/transfers',
      payload,
    );
    return this.processResponse<TransferResponse>(response);
  }

  /**
   * Query transaction status (TQS)
   */
  /**
   * Transaction status (TQS) by session id, or by our own paymentReference
   * when there is no session id (SafeHaven accepts either; verified on the
   * sandbox 1 Oct 2026). Unknown → 400 "Unable to locate record".
   */
  async getStatus(
    key: string | { sessionId?: string; paymentReference?: string },
  ): Promise<TransferResponse> {
    const body = typeof key === 'string' ? { sessionId: key } : key;
    const response = await this.client.post<TransferResponse>(
      '/transfers/tqs',
      body,
    );
    return this.processResponse<TransferResponse>(response);
  }
}
