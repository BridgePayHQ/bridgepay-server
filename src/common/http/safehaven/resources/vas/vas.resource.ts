import type { AxiosResponse } from 'axios';
import { SafeHavenResourceAbstract } from '../resource.abstract';

export interface VasService {
  _id: string;
  name: string;
  identifier: string;
  description?: string;
}

export interface VasCategory {
  _id: string;
  name: string;
  identifier: string;
  isFixedAmount?: boolean;
  description?: string;
  logoUrl?: string | null;
  /** The provider's commission on this category, e.g. MTN airtime 3.5%. */
  providerCommission?: VasCommission | null;
}

export interface VasCommission {
  flatAmount?: number | null;
  percentageAmount?: number | null;
  minCap?: number | null;
  maxCap?: number | null;
}

export interface VasProduct {
  name: string;
  bundleCode: string;
  /** Naira; null for a top-up, where the customer chooses the amount. */
  amount: number | null;
  duration?: string | null;
  /**
   * Data plans have no name or duration: SafeHaven describes them here,
   * as "2.5GB@N600 2days" (MTN, Airtel) or just "30 Days" (Glo, MTN
   * corporate, whose bundle code is the description). Not in their docs.
   */
  validity?: string | null;
  isAmountFixed?: boolean;
}

export interface VasVerification {
  name?: string | null;
  address?: string | null;
  vendType?: string | null;
  meterNo?: string | null;
  discoCode?: string | null;
  /** Naira. */
  minVendAmount?: number | null;
  /** Naira. */
  maxVendAmount?: number | null;
  outstanding?: number | null;
  debtRepayment?: number | null;
}

/** The fields shared by a payment answer and a transaction lookup. */
export interface VasPayment {
  id?: string;
  _id?: string;
  reference?: string;
  status?: string;
  transactionStatus?: string;
  paymentStatus?: string;
  reversalPaymentReference?: string | null;
  utilityToken?: string | null;
  amount?: number;
  /** Our reference, as sent with the payment. Only on the list's records. */
  externalReference?: string | null;
  /**
   * The face value, what actually left the debit account, and any fee. Only
   * on the records GET /vas/transactions lists: GET /vas/transaction/:id
   * answers with a short record that has none of them (seen in sandbox,
   * whatever the docs say). The docs don't give the unit, so they are only
   * ever compared with each other.
   */
  transactionAmount?: number | null;
  debitedAmount?: number | null;
  transactionFee?: number | null;
}

interface VasPaymentBase {
  serviceCategoryId: string;
  /** Naira. */
  amount: number;
  debitAccountNumber: string;
  /** Our payment reference; transactions can be looked up by it. */
  externalReference: string;
}

export interface VasUtilityPayment extends VasPaymentBase {
  meterNumber: string;
  vendType: string;
}

export interface VasAirtimePayment extends VasPaymentBase {
  phoneNumber: string;
}

export interface VasDataPayment extends VasAirtimePayment {
  bundleCode: string;
}

export interface VasCablePayment extends VasPaymentBase {
  cardNumber: string;
  bundleCode: string;
}

/** SafeHaven value-added services: electricity, airtime, data and cable TV. */
export class VasResource extends SafeHavenResourceAbstract {
  private unwrap<T>(response: AxiosResponse<{ data?: T; message?: string } | T>): T {
    return this.processResponse<T>(response);
  }

  async services(): Promise<VasService[]> {
    return this.unwrap<VasService[]>(await this.client.get('/vas/services'));
  }

  async categories(serviceId: string): Promise<VasCategory[]> {
    return this.unwrap<VasCategory[]>(
      await this.client.get(`/vas/service/${serviceId}/service-categories`),
    );
  }

  async products(categoryId: string): Promise<VasProduct[]> {
    return this.unwrap<VasProduct[]>(
      await this.client.get(`/vas/service-category/${categoryId}/products`),
    );
  }

  /** Checks a meter or smart card number. Moves no money. */
  async verify(serviceCategoryId: string, entityNumber: string): Promise<VasVerification> {
    return this.unwrap<VasVerification>(
      await this.client.post('/vas/verify', { serviceCategoryId, entityNumber }),
    );
  }

  async payUtility(body: VasUtilityPayment): Promise<VasPayment> {
    return this.pay('/vas/pay/utility', body);
  }

  async payAirtime(body: VasAirtimePayment): Promise<VasPayment> {
    return this.pay('/vas/pay/airtime', body);
  }

  async payData(body: VasDataPayment): Promise<VasPayment> {
    return this.pay('/vas/pay/data', body);
  }

  async payCable(body: VasCablePayment): Promise<VasPayment> {
    return this.pay('/vas/pay/cable-tv', body);
  }

  /** Looks a payment up by SafeHaven's id or our `externalReference`. */
  async transaction(idOrReference: string): Promise<VasPayment> {
    return this.unwrap<VasPayment>(
      await this.client.get(`/vas/transaction/${encodeURIComponent(idOrReference)}`),
    );
  }

  /**
   * SafeHaven's full records of our recent payments, newest first. The only
   * place the debited amount is given.
   */
  async transactions(): Promise<VasPayment[]> {
    const list = this.unwrap<VasPayment[]>(await this.client.get('/vas/transactions'));
    return Array.isArray(list) ? list : [];
  }

  private async pay(path: string, body: VasPaymentBase): Promise<VasPayment> {
    return this.unwrap<VasPayment>(
      await this.client.post(path, { ...body, channel: 'WEB' }),
    );
  }
}
