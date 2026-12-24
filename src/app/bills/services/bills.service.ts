import {
  BadRequestException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PricingService } from '../../pricing/pricing.service';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { UserStatus } from '@common/enums/status.enum';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type {
  VasCategory,
  VasPayment,
  VasProduct,
  VasVerification,
  VasCommission,
} from '@common/http/safehaven/resources/vas/vas.resource';
import { CacheService } from '@common/redis/cache.service';
import { TransactionStatus } from '@common/schemas/status.schema';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { TierService } from '../../master/kyc/services/tier.service';
import { classifyProviderFailure } from '../../merchants/provider-outcome';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { HoldKind } from '../../wallets/schemas/balance-hold.schema';
import {
  HoldResult,
  WalletLedgerService,
} from '../../wallets/services/wallet-ledger.service';
import {
  BILL_LABEL,
  BILL_SERVICE_IDENTIFIER,
  BillType,
  customerNumberProblem,
} from '../bills.util';
import { PayBillDto, VerifyBillDto } from '../dtos/bills.dto';
import {
  cashbackPercent,
  commissionFromTerms,
  expectedCommission,
  customerShareFor,
  splitFromSchedule,
  splitCommission,
  type BillCommissionSplit,
} from '../bill-commission';
import {
  BillSettlementService,
  BillTransaction,
  mockToken,
} from './bill-settlement.service';

/** ₦50, the floor for bills whose provider doesn't state one. */
const MIN_BILL_KOBO = 5_000;
const CATEGORY_TTL_SECONDS = 60 * 60;
const PRODUCT_TTL_SECONDS = 15 * 60;

export interface BillCategoryView {
  id: string;
  name: string;
  identifier: string;
  logo_url: string | null;
  /** The customer's cashback as a percent of the bill; 0 when there is none. */
  cashback_percent: number;
}

/** Server-side only: the category with SafeHaven's commission terms. */
export interface BillCategory extends Omit<BillCategoryView, 'cashback_percent'> {
  provider_commission: VasCommission | null;
}

export interface BillProductView {
  name: string;
  bundle_code: string;
  /** Null when the customer chooses the amount. */
  amount_kobo: number | null;
  duration: string | null;
}

export interface BillCustomerView {
  customer_name: string | null;
  address: string | null;
  vend_type: string | null;
  min_amount_kobo: number | null;
  max_amount_kobo: number | null;
}

const MOCK_CATEGORIES: Record<BillType, Omit<BillCategoryView, 'cashback_percent'>> = {
  [BillType.ELECTRICITY]: mockCategory('1', 'IKEDC', 'IKEJA'),
  [BillType.AIRTIME]: mockCategory('2', 'MTN', 'MTN'),
  [BillType.DATA]: mockCategory('3', 'MTN Data', 'MTN'),
  [BillType.CABLE]: mockCategory('4', 'DSTV', 'DSTV'),
};

function mockCategory(id: string, name: string, identifier: string): Omit<BillCategoryView, 'cashback_percent'> {
  return { id: id.padStart(24, '0'), name, identifier, logo_url: null };
}

/** Airtime, data, cable TV and electricity, paid from the customer's wallet. */
@Injectable()
export class BillsService {
  private readonly logger = new Logger(BillsService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly configService: ConfigService,
    private readonly cacheService: CacheService,
    private readonly ledger: WalletLedgerService,
    private readonly tierService: TierService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly savingsLedger: SavingsLedgerService,
    private readonly settlement: BillSettlementService,
    private readonly pricing: PricingService,
  ) {}

  // ─── Catalogue ────────────────────────────────────────────────────────────

  /**
   * Completed bills for a month (Lagos time), by bill type and provider:
   * face value, what SafeHaven actually debited and the commission left over
   * (see BillSettlementService.recordProviderAmounts), with SafeHaven's rate.
   * Bills paid before recording started count as not recorded.
   */
  async commissionSummary(month?: string) {
    const [y, m] = (month ?? lagosMonth(new Date())).split('-').map(Number);
    // Lagos is UTC+1 all year.
    const from = new Date(Date.UTC(y, m - 1, 1, -1));
    const to = new Date(Date.UTC(y, m, 1, -1));
    const rows = await this.transactionModel.aggregate<{
      _id: { type: string; provider: string };
      count: number;
      face_kobo: number;
      recorded: number;
      recorded_face_kobo: number;
      debited_kobo: number;
      commission_kobo: number;
      rate_percent: number | null;
    }>([
      {
        $match: {
          type: TransactionType.BILL_PAYMENT,
          status: TransactionStatus.COMPLETED,
          created_at: { $gte: from, $lt: to },
        },
      },
      {
        $addFields: {
          recorded: { $ne: [{ $type: '$meta.provider_commission_kobo' }, 'missing'] },
        },
      },
      {
        $group: {
          _id: { type: '$meta.bill_type', provider: '$meta.recipient_name' },
          count: { $sum: 1 },
          face_kobo: { $sum: '$amount' },
          recorded: { $sum: { $cond: ['$recorded', 1, 0] } },
          recorded_face_kobo: { $sum: { $cond: ['$recorded', '$amount', 0] } },
          debited_kobo: { $sum: { $ifNull: ['$meta.provider_debited_kobo', 0] } },
          commission_kobo: { $sum: { $ifNull: ['$meta.provider_commission_kobo', 0] } },
          rate_percent: { $max: '$meta.provider_commission.percentageAmount' },
        },
      },
      { $sort: { commission_kobo: -1, face_kobo: -1 } },
    ]);

    const providers = rows.map((r) => ({
      bill_type: r._id.type,
      provider: r._id.provider,
      bills: r.count,
      face_value_kobo: r.face_kobo,
      recorded_bills: r.recorded,
      recorded_face_value_kobo: r.recorded_face_kobo,
      debited_kobo: r.debited_kobo,
      commission_kobo: r.commission_kobo,
      /** SafeHaven's published rate for the provider, when it sends one. */
      safehaven_rate_percent: r.rate_percent ?? null,
    }));
    const sum = (k: 'bills' | 'face_value_kobo' | 'recorded_bills' | 'commission_kobo') =>
      providers.reduce((t, p) => t + p[k], 0);
    return {
      month: `${y}-${String(m).padStart(2, '0')}`,
      totals: {
        bills: sum('bills'),
        face_value_kobo: sum('face_value_kobo'),
        recorded_bills: sum('recorded_bills'),
        commission_kobo: sum('commission_kobo'),
      },
      providers,
    };
  }

  /**
   * For the confirm screen: the fee and the customer's cashback, from
   * SafeHaven's published commission and the split. Only the customer's
   * side: the commission and BridgePay's share are never sent to the app.
   * An estimate: the final cashback uses what SafeHaven actually debits.
   * Zero while the split is turned off.
   */
  async quote(type: BillType, categoryId: string, amountKobo: number) {
    const category = await this.findCategory(type, categoryId);
    const split = await this.commissionSplit();
    const commissionKobo = split.enabled
      ? commissionFromTerms(amountKobo, category.provider_commission) ||
        expectedCommission(split, type, amountKobo)
      : 0;
    const { cashbackKobo } = splitCommission(
      commissionKobo,
      customerShareFor(split, type, category.identifier),
    );
    return {
      amount_kobo: amountKobo,
      fee_kobo: 0,
      cashback_kobo: cashbackKobo,
      /** What the customer ends up paying: the amount less the cashback. */
      net_cost_kobo: amountKobo - cashbackKobo,
      estimated: true,
    };
  }

  /** The split in force (the Pricing page's Bills section). */
  private async commissionSplit(): Promise<BillCommissionSplit> {
    return Promise.resolve(splitFromSchedule(this.pricing.current().schedule.bills));
  }

  /** The providers for a kind of bill, as the app sees them. */
  async categories(type: BillType): Promise<BillCategoryView[]> {
    const split = await this.commissionSplit();
    return (await this.categoriesWithTerms(type)).map((c) => ({
      ...toCategoryView(c),
      cashback_percent: cashbackPercent(split, type, c.identifier, c.provider_commission),
    }));
  }

  private async categoriesWithTerms(type: BillType): Promise<BillCategory[]> {
    if (this.mocked()) {
      return [{ ...MOCK_CATEGORIES[type], provider_commission: null }];
    }
    return this.cacheService.wrap(
      // v2: the cached entries now carry the commission terms.
      `bills:categories:v2:${type}`,
      async () => {
        const vas = this.safeHavenService.vas();
        const service = (await vas.services()).find(
          (s) => s.identifier === BILL_SERVICE_IDENTIFIER[type],
        );
        if (!service) return [];
        return (await vas.categories(service._id)).map(toCategory);
      },
      CATEGORY_TTL_SECONDS,
    );
  }

  async products(type: BillType, categoryId: string): Promise<BillProductView[]> {
    await this.findCategory(type, categoryId);
    if (type !== BillType.DATA && type !== BillType.CABLE) return [];
    if (this.mocked()) {
      return [
        {
          name: type === BillType.DATA ? '1GB, 30 days' : 'Compact, 1 month',
          bundle_code: 'mock-bundle',
          amount_kobo: 100_000,
          duration: type === BillType.DATA ? '30 days' : '1 month',
        },
      ];
    }
    return this.cacheService.wrap(
      `bills:products:${categoryId}`,
      async () => {
        const products = await this.safeHavenService.vas().products(categoryId);
        const unnamed = products.filter((p) => !text(p.name)).length;
        if (unnamed) {
          this.logger.warn(
            `SafeHaven sent ${unnamed} of ${products.length} ${type} plans for category ${categoryId} without a name`,
          );
        }
        return products.map(toProductView);
      },
      PRODUCT_TTL_SECONDS,
    );
  }

  /** Who a meter or smart card belongs to, shown before the customer pays. */
  async verify(dto: VerifyBillDto): Promise<BillCustomerView> {
    if (dto.type !== BillType.ELECTRICITY && dto.type !== BillType.CABLE) {
      throw new CustomException(
        'Only meter and smart card numbers can be verified.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    this.assertCustomerNumber(dto.type, dto.customer_number);
    await this.findCategory(dto.type, dto.category_id);
    return toCustomerView(await this.lookUpCustomer(dto.category_id, dto.customer_number));
  }

  // ─── Pay ──────────────────────────────────────────────────────────────────

  /** The same idempotency key always returns the first result, never a second payment. */
  async pay(userId: string, dto: PayBillDto, idempotencyKey: string) {
    const existing = await this.findByKey(userId, idempotencyKey);
    if (existing) return toBillView(existing);

    this.assertCustomerNumber(dto.type, dto.customer_number);
    if (dto.amount_kobo % 100 !== 0) {
      throw invalid('Enter an amount in whole naira.');
    }

    const user = await this.userModel.findById(userId).select('+transaction_pin');
    if (!user) throw new NotFoundException('User not found');
    if (user.status !== UserStatus.ACTIVE) {
      throw new CustomException(
        'Your account is not active. Please contact support.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }
    if (!user.transaction_pin) {
      throw new CustomException(
        'Transaction PIN is not set. Please create a PIN first.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.PIN_REQUIRED,
      );
    }
    await verifyTransactionPin(this.userModel, userId, user.transaction_pin, dto.pin);

    const category = await this.findCategory(dto.type, dto.category_id);
    const product = await this.resolveProduct(dto);
    const customer =
      dto.type === BillType.ELECTRICITY || dto.type === BillType.CABLE
        ? await this.lookUpCustomer(dto.category_id, dto.customer_number)
        : null;
    this.assertAmount(dto, customer);
    if (dto.type === BillType.ELECTRICITY && !customer?.vendType) {
      throw invalid('We couldn’t confirm this meter. Please check the number.');
    }

    const limit = await this.tierService.checkTransactionLimit(user.tier, dto.amount_kobo);
    if (!limit.allowed) {
      throw await this.tierService.limitExceeded(user.tier, limit.reason ?? 'This amount is above your account limit.', 'single', HttpStatus.BAD_REQUEST);
    }
    const daily = await this.tierService.checkDailyVolume(userId, dto.amount_kobo, user.tier);
    if (!daily.allowed) {
      throw await this.tierService.limitExceeded(user.tier, daily.reason ?? 'This would exceed your daily limit.', 'daily', HttpStatus.BAD_REQUEST);
    }

    const account = await this.accountModel.findOne({ user_id: userId });
    if (!account?.account_number) {
      throw invalid('Your BridgePay account isn’t ready to make payments yet.');
    }

    const label = BILL_LABEL[dto.type];
    const reference = `BPB-${ulid()}`;
    let tx: TransactionDocument;
    try {
      tx = await this.transactionModel.create({
        user_id: userId,
        amount: dto.amount_kobo,
        currency_code: 'NGN',
        description: `${category.name} ${label.toLowerCase()}`,
        reference,
        type: TransactionType.BILL_PAYMENT,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PROCESSING,
        idempotency_key: idempotencyKey,
        meta: {
          bill: true,
          bill_type: dto.type,
          bill_label: label,
          category_id: dto.category_id,
          recipient_name: category.name,
          // SafeHaven's commission terms when the bill was paid.
          provider_commission: category.provider_commission,
          provider_identifier: category.identifier,
          // For the app's history: SafeHaven's logo for the provider.
          provider_logo_url: category.logo_url,
          customer_number: dto.customer_number,
          customer_name: customer?.name ?? null,
          vend_type: customer?.vendType ?? null,
          product_name: product?.name ?? null,
          bundle_code: dto.bundle_code ?? null,
          amount_naira: koboToNaira(dto.amount_kobo),
          channel: 'BridgePay Wallet',
        },
      });
    } catch (err) {
      // Two requests with one key: the first created it, so answer with that.
      if ((err as { code?: number }).code === 11000) {
        const winner = await this.findByKey(userId, idempotencyKey);
        if (winner) return toBillView(winner);
      }
      throw err;
    }

    await this.holdFunds(tx, userId, dto.amount_kobo);

    let answer: VasPayment;
    try {
      answer = await this.send(tx, dto, account.account_number);
    } catch (err) {
      this.audit(userId, reference, dto, 'failed', err);
      if (classifyProviderFailure(err) === 'unknown') {
        // It may have gone through, so the money stays held until SafeHaven says.
        this.logger.error(`Bill ${reference}: no definite answer from SafeHaven`, err);
        await this.transactionModel.updateOne(
          { _id: tx._id },
          { $set: { 'meta.awaiting_provider': true } },
        );
        return this.currentView(tx);
      }
      await this.settlement.fail(tx, errorText(err), false);
      throw new CustomException(
        'We couldn’t complete this payment. Your balance is unchanged, so please try again.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.PROVIDER_ERROR,
      );
    }
    this.audit(userId, reference, dto, 'success');

    await this.transactionModel.updateOne(
      { _id: tx._id },
      {
        $set: {
          'meta.provider_id': answer.id ?? answer._id ?? null,
          'meta.provider_reference': answer.reference ?? null,
          'meta.provider_status': answer.status ?? null,
          'meta.awaiting_provider': true,
        },
      },
    );
    await this.settlement.apply(tx, answer);
    return this.currentView(tx);
  }

  /** One of the customer's own bills, for checking one still processing. */
  async getPayment(userId: string, reference: string) {
    const tx = await this.transactionModel
      .findOne({ reference, user_id: userId, 'meta.bill': true })
      .lean<BillTransaction & Pick<Transaction, 'status'>>();
    if (!tx) throw new NotFoundException('Payment not found');
    return toBillView(tx);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private mocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }

  private findByKey(userId: string, idempotencyKey: string) {
    return this.transactionModel
      .findOne({ idempotency_key: idempotencyKey, user_id: userId, 'meta.bill': true })
      .lean<BillTransaction & Pick<Transaction, 'status'>>();
  }

  private async currentView(tx: TransactionDocument) {
    const current = await this.transactionModel
      .findById(tx._id)
      .lean<BillTransaction & Pick<Transaction, 'status'>>();
    return toBillView(current ?? tx);
  }

  private assertCustomerNumber(type: BillType, value: string): void {
    const problem = customerNumberProblem(type, value);
    if (problem) throw invalid(problem);
  }

  private async findCategory(type: BillType, id: string): Promise<BillCategory> {
    const category = (await this.categoriesWithTerms(type)).find((c) => c.id === id);
    if (!category) throw new NotFoundException('Provider not found');
    return category;
  }

  /** The price comes from SafeHaven's list, never from the app alone. */
  private async resolveProduct(dto: PayBillDto): Promise<BillProductView | null> {
    if (dto.type !== BillType.DATA && dto.type !== BillType.CABLE) return null;
    if (!dto.bundle_code) throw invalid('Choose a plan.');
    // SafeHaven reuses bundle codes: MTN's code "9" is 100MB for ₦100 and
    // 5GB for ₦1,500. The code and the price together pick the plan.
    const sameCode = (await this.products(dto.type, dto.category_id)).filter(
      (p) => p.bundle_code === dto.bundle_code,
    );
    if (!sameCode.length) throw invalid('That plan is no longer available.');
    const product = sameCode.find(
      (p) => p.amount_kobo === null || p.amount_kobo === dto.amount_kobo,
    );
    if (!product) {
      throw invalid('The price of this plan has changed. Please choose it again.');
    }
    return product;
  }

  private assertAmount(dto: PayBillDto, customer: VasVerification | null): void {
    const min = customer?.minVendAmount ? nairaToKobo(customer.minVendAmount) : MIN_BILL_KOBO;
    if (dto.amount_kobo < min) {
      throw invalid(`The minimum amount is ₦${koboToNaira(min).toLocaleString('en-NG')}.`);
    }
    if (customer?.maxVendAmount && dto.amount_kobo > nairaToKobo(customer.maxVendAmount)) {
      throw invalid(
        `The maximum amount is ₦${customer.maxVendAmount.toLocaleString('en-NG')}.`,
      );
    }
  }

  private async lookUpCustomer(categoryId: string, number: string): Promise<VasVerification> {
    if (this.mocked()) {
      return { name: 'Test Customer', vendType: 'PREPAID', minVendAmount: 500 };
    }
    try {
      return await this.safeHavenService.vas().verify(categoryId, number);
    } catch (err) {
      if (err instanceof BadRequestException) {
        throw invalid('We couldn’t find that number. Please check it and try again.');
      }
      throw err;
    }
  }

  private async holdFunds(
    tx: TransactionDocument,
    userId: string,
    amountKobo: number,
  ): Promise<void> {
    let held: HoldResult;
    const markFailed = (reason: string) =>
      this.transactionModel.updateOne(
        { _id: tx._id },
        { $set: { status: TransactionStatus.FAILED, transaction_status: reason } },
      );
    try {
      held = await this.ledger.reserve(userId, tx.reference, amountKobo, HoldKind.BILL);
    } catch (err) {
      await markFailed('balance_unavailable');
      throw err;
    }
    if (!held.held) {
      await markFailed('insufficient_funds');
      throw await this.savingsLedger.insufficientFunds(
        userId,
        amountKobo,
        'Insufficient balance for this payment.',
      );
    }
  }

  private send(
    tx: TransactionDocument,
    dto: PayBillDto,
    debitAccountNumber: string,
  ): Promise<VasPayment> {
    if (this.mocked()) {
      this.logger.log(`[MOCK] Bill ${tx.reference} treated as successful`);
      return Promise.resolve({ status: 'successful', utilityToken: mockToken(tx) });
    }
    const vas = this.safeHavenService.vas();
    const base = {
      serviceCategoryId: dto.category_id,
      amount: koboToNaira(dto.amount_kobo),
      debitAccountNumber,
      externalReference: tx.reference,
    };
    switch (dto.type) {
      case BillType.ELECTRICITY:
        return vas.payUtility({
          ...base,
          meterNumber: dto.customer_number,
          vendType: String(tx.meta.vend_type),
        });
      case BillType.AIRTIME:
        return vas.payAirtime({ ...base, phoneNumber: dto.customer_number });
      case BillType.DATA:
        return vas.payData({
          ...base,
          phoneNumber: dto.customer_number,
          bundleCode: dto.bundle_code!,
        });
      case BillType.CABLE:
        return vas.payCable({
          ...base,
          cardNumber: dto.customer_number,
          bundleCode: dto.bundle_code!,
        });
    }
  }

  /** Never records the token or the customer's numbers. */
  private audit(
    userId: string,
    reference: string,
    dto: PayBillDto,
    outcome: 'success' | 'failed',
    err?: unknown,
  ): void {
    this.safeHavenAuditLog.log({
      user_id: userId,
      operation_type: SafeHavenOperationType.BILL_PAYMENT,
      request_payload: {
        type: dto.type,
        category_id: dto.category_id,
        amount_kobo: dto.amount_kobo,
      },
      outcome,
      error_message: err ? errorText(err) : null,
      reference,
    });
  }
}

function invalid(message: string): CustomException {
  return new CustomException(message, HttpStatus.BAD_REQUEST, ErrorCodes.VALIDATION_ERROR);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : 'bill_payment_failed';
}

function toCategory(c: VasCategory): BillCategory {
  return {
    id: c._id,
    name: c.name,
    identifier: c.identifier,
    logo_url: c.logoUrl ?? null,
    provider_commission: c.providerCommission ?? null,
  };
}

/** What the app sees: commission terms stay on the server. */
function toCategoryView(c: BillCategory): BillCategoryView {
  return { id: c.id, name: c.name, identifier: c.identifier, logo_url: c.logo_url, cashback_percent: 0 };
}

/** Trimmed text, or null when SafeHaven sent nothing useful. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** "30days" as "30 days", "1Day" as "1 day". */
function tidyPeriod(period: string): string {
  return period
    .replace(/(\d)\s*([a-z]+)/gi, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const PERIOD_ONLY = /^\d+\s*(hrs?|hours?|days?|weeks?|months?)$/i;
/** "2.5GB@N600 2days": the plan, then its price, then how long it lasts. */
const DESCRIBED = /^(.+?)\s*@\s*N?[\d,.]+k?\s*(.*)$/i;

/**
 * A plan's name and duration. TV plans carry both; data plans carry
 * neither, only SafeHaven's `validity` text and a bundle code that is
 * either a bare number ("20") or the plan's description.
 */
export function describePlan(p: VasProduct): { name: string; duration: string | null } {
  const validity = text(p.validity);
  const code = text(p.bundleCode);
  let description: string | null = null;
  let period: string | null = null;
  const described = validity ? DESCRIBED.exec(validity) : null;
  if (described) {
    description = described[1].trim();
    period = text(described[2]) && tidyPeriod(described[2]);
  } else if (validity && PERIOD_ONLY.test(validity)) {
    period = tidyPeriod(validity);
  } else {
    description = validity;
  }
  // A bare-number code ("20", "349.03") means nothing to a customer.
  const readableCode = code && !/^[\d.]+$/.test(code) ? code : null;
  return {
    name: text(p.name) ?? description ?? text(p.duration) ?? readableCode ?? period ?? p.bundleCode,
    duration: text(p.duration) ?? period,
  };
}

function toProductView(p: VasProduct): BillProductView {
  return {
    ...describePlan(p),
    bundle_code: p.bundleCode,
    amount_kobo: p.amount === null || p.amount === undefined ? null : nairaToKobo(p.amount),
  };
}

function toCustomerView(v: VasVerification): BillCustomerView {
  return {
    customer_name: v.name ?? null,
    address: v.address ?? null,
    vend_type: v.vendType ?? null,
    min_amount_kobo: v.minVendAmount ? nairaToKobo(v.minVendAmount) : null,
    max_amount_kobo: v.maxVendAmount ? nairaToKobo(v.maxVendAmount) : null,
  };
}

function toBillView(tx: BillTransaction & Pick<Transaction, 'status'>) {
  const meta = tx.meta ?? {};
  return {
    id: String(tx._id),
    reference: tx.reference,
    type: meta.bill_type as BillType,
    provider: meta.recipient_name as string,
    customer_number: meta.customer_number as string,
    customer_name: (meta.customer_name as string | null) ?? null,
    product_name: (meta.product_name as string | null) ?? null,
    amount_kobo: tx.amount,
    /** What the customer got back on this bill; 0 until it completes. */
    cashback_kobo: Number(meta.bill_cashback_kobo ?? 0) || 0,
    status: String(tx.status).toLowerCase(),
    token: (meta.utility_token as string | undefined) ?? null,
    created_at: tx.created_at,
  };
}

/** "YYYY-MM" for a date in Lagos (UTC+1). */
function lagosMonth(d: Date): string {
  const lagos = new Date(d.getTime() + 60 * 60 * 1000);
  return `${lagos.getUTCFullYear()}-${String(lagos.getUTCMonth() + 1).padStart(2, '0')}`;
}
