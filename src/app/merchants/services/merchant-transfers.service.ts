import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import axios from 'axios';
import { CustomException } from '@common/exceptions/custom.exception';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { MerchantDocument } from '../schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import {
  WithdrawalBeneficiary,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalQuoteDocument,
} from '../schemas/withdrawal.schema';
import { CreateWithdrawalDto } from '../dtos/ledger.dto';
import {
  QuoteTransferDto,
  ResolveTransferRecipientDto,
} from '../dtos/transfers.dto';
import { MOCK_BANKS } from '../mock-banks';
import { priceTransfer } from '../transfer-pricing';
import {
  DEFAULT_BANK_LOGOS_URL,
  indexBankLogos,
  logoFor,
  type BankLogoEntry,
  type BankLogoIndex,
} from '../bank-logos';
import { assertRole, CAN_MOVE_MONEY } from '../merchant-roles';
import { MerchantsService } from './merchants.service';
import { MerchantTransferLimitsService } from './merchant-transfer-limits.service';
import {
  MIN_WITHDRAWAL_KOBO,
  QUOTE_TTL_MS,
  WithdrawalsService,
} from './withdrawals.service';

/** The bank list changes rarely; one fetch serves six hours of pickers. */
const BANKS_CACHE_MS = 6 * 60 * 60 * 1_000;
const BRIDGEPAY_BANK_NAME = 'BridgePay (Safe Haven MFB)';
/** Logos change even more rarely; a failed fetch is retried sooner. */
const LOGOS_CACHE_MS = 24 * 60 * 60 * 1_000;
const LOGOS_RETRY_MS = 10 * 60 * 1_000;
const LOGOS_TIMEOUT_MS = 5_000;
const NO_LOGOS: BankLogoIndex = { byCode: new Map(), byName: new Map() };

export interface TransferBank {
  code: string;
  name: string;
  /** The bank BridgePay accounts live in; listed first in the picker. */
  is_bridgepay: boolean;
  /** The bank's logo, or null (the app then shows its initials). */
  logo_url: string | null;
}

/**
 * Transfers from a purpose to any other account, for every organisation
 * type. This service owns the parts that differ from a settlement withdrawal
 * (the bank list, confirming the recipient, pricing against the limits). The money movement itself is `WithdrawalsService.create`, so a
 * transfer gets the same record-first debit, idempotency, status recovery and
 * review as a withdrawal.
 */
@Injectable()
export class MerchantTransfersService {
  private readonly logger = new Logger(MerchantTransfersService.name);
  private bankCache: {
    at: number;
    banks: Omit<TransferBank, 'logo_url'>[];
  } | null = null;
  private logoCache: { at: number; ok: boolean; index: BankLogoIndex } | null =
    null;

  constructor(
    @InjectModel(WithdrawalQuote.name)
    private readonly quoteModel: Model<WithdrawalQuoteDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly configService: ConfigService,
    private readonly merchantsService: MerchantsService,
    private readonly withdrawalsService: WithdrawalsService,
    private readonly limits: MerchantTransferLimitsService,
    private readonly safeHavenService: SafeHavenService,
  ) {}

  // ─── Banks ────────────────────────────────────────────────────────────────

  async getBanks(staffId: string): Promise<TransferBank[]> {
    await this.transferContext(staffId, 'send a transfer');
    return this.loadBanks();
  }

  // ─── Recipient ────────────────────────────────────────────────────────────

  /** Confirms an account by name enquiry so the sender sees who they are paying. */
  async resolve(staffId: string, dto: ResolveTransferRecipientDto) {
    const { merchant } = await this.transferContext(staffId, 'send a transfer');
    const { beneficiary } = await this.confirmBeneficiary(
      merchant,
      dto.bank_code,
      dto.account_number,
    );
    return {
      bank_code: beneficiary.bank_code,
      bank_name: beneficiary.bank_name,
      account_number: beneficiary.account_number,
      account_name: beneficiary.account_name,
    };
  }

  // ─── Quote ────────────────────────────────────────────────────────────────

  /**
   * Prices a transfer and confirms the recipient again. The account name is
   * always the provider's answer, never what the client sent.
   */
  async quote(staffId: string, dto: QuoteTransferDto) {
    const { merchant } = await this.transferContext(staffId, 'send a transfer');
    const merchantId = merchant._id.toString();

    const purpose = await this.purposeModel.findOne({
      _id: dto.purpose_id,
      merchant_id: merchantId,
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose) throw new NotFoundException('Purpose not found');

    if (dto.amount_kobo < MIN_WITHDRAWAL_KOBO) {
      throw new ValidationException(
        `The minimum transfer is ₦${MIN_WITHDRAWAL_KOBO / 100}.`,
        { amount_kobo: [`Enter at least ${MIN_WITHDRAWAL_KOBO} kobo.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    await this.limits.assertWithin(merchantId, dto.amount_kobo);

    // BridgePay's pricing sheet: book-to-book inside BridgePay, or interbank
    // by this week's tier.
    const internal = dto.bank_code === this.bridgepayBankCode();
    const feeBreakdown = priceTransfer(dto.amount_kobo, {
      internal,
      sentThisWeek: internal ? 0 : await this.limits.sentThisWeek(merchantId),
    });
    const feeKobo = feeBreakdown.total_kobo;
    const totalKobo = dto.amount_kobo + feeKobo;
    if (totalKobo > purpose.balance_kobo) {
      throw new CustomException(
        `${purpose.name} has ${(purpose.balance_kobo / 100).toLocaleString('en-NG')} naira available; this transfer needs ${(totalKobo / 100).toLocaleString('en-NG')} including the fee.`,
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    const { beneficiary, enquiryRef } = await this.confirmBeneficiary(
      merchant,
      dto.bank_code,
      dto.account_number,
    );
    const narration = dto.narration || null;
    const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);
    const quote = await this.quoteModel.create({
      merchant_id: merchantId,
      purpose_id: purpose._id.toString(),
      staff_id: staffId,
      kind: WithdrawalKind.TRANSFER,
      amount_kobo: dto.amount_kobo,
      fee_kobo: feeKobo,
      total_debit_kobo: totalKobo,
      beneficiary,
      narration,
      fee_breakdown: feeBreakdown,
      name_enquiry_reference: enquiryRef,
      expires_at: expiresAt,
    });

    return {
      quote_id: quote._id.toString(),
      kind: WithdrawalKind.TRANSFER,
      purpose: {
        id: purpose._id.toString(),
        name: purpose.name,
        icon: purpose.icon,
        color: purpose.color,
      },
      amount_kobo: dto.amount_kobo,
      fee_kobo: feeKobo,
      fee_breakdown: feeBreakdown,
      total_debit_kobo: totalKobo,
      beneficiary: {
        bank_name: beneficiary.bank_name,
        account_name: beneficiary.account_name,
        account_last4: beneficiary.account_number.slice(-4),
        verified: true,
      },
      narration,
      expires_at: expiresAt.toISOString(),
    };
  }

  // ─── Create ───────────────────────────────────────────────────────────────

  /** Confirms a transfer quote with the passcode and sends it. */
  async create(
    staffId: string,
    dto: CreateWithdrawalDto,
    idempotencyKey: string,
  ) {
    return this.withdrawalsService.create(
      staffId,
      dto,
      idempotencyKey,
      WithdrawalKind.TRANSFER,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** The staff member and organisation, once both are allowed to transfer. */
  private async transferContext(staffId: string, action: string) {
    const context = await this.merchantsService.getContext(staffId);
    assertRole(context.staff, CAN_MOVE_MONEY, action);
    const blocker = this.withdrawalsService.blockerFor(
      context.merchant,
      WithdrawalKind.TRANSFER,
    );
    // 403, not 401: the session is fine, this organisation may not transfer yet.
    if (blocker) {
      throw new CustomException(
        blocker,
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    return context;
  }

  private async confirmBeneficiary(
    merchant: MerchantDocument,
    bankCode: string,
    accountNumber: string,
  ): Promise<{
    beneficiary: WithdrawalBeneficiary;
    enquiryRef: string | null;
  }> {
    const bank = (await this.loadBanks()).find((b) => b.code === bankCode);
    if (!bank) {
      throw new ValidationException('Choose a bank from the list.', {
        bank_code: ['This bank is not supported.'],
      });
    }
    if (bank.is_bridgepay && accountNumber === merchant.account_number) {
      throw new ValidationException(
        'That is your organisation’s own BridgePay account. Send to a different account.',
        { account_number: ['You cannot transfer to your own account.'] },
      );
    }

    if (this.isSafeHavenMocked()) {
      return {
        beneficiary: {
          bank_name: bank.name,
          bank_code: bank.code,
          account_number: accountNumber,
          account_name: `Test Account ${accountNumber.slice(-4)}`,
        },
        enquiryRef: null,
      };
    }

    let accountName = '';
    let enquiryRef: string | null = null;
    try {
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: bank.code,
        accountNumber,
      });
      accountName = enquiry.accountName?.trim() ?? '';
      enquiryRef = enquiry.sessionId ?? null;
    } catch (err) {
      this.logger.warn(
        `Name enquiry failed for bank ${bank.code}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!accountName) {
      throw new ValidationException(
        'We couldn’t confirm that account. Check the account number and the bank.',
        { account_number: ['No account was found with this number.'] },
      );
    }
    return {
      beneficiary: {
        bank_name: bank.name,
        bank_code: bank.code,
        account_number: accountNumber,
        account_name: accountName,
      },
      enquiryRef,
    };
  }

  /** SafeHaven's bank code: an account there is a BridgePay account. */
  private bridgepayBankCode(): string {
    return this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '';
  }

  /** The bank list with each bank's logo, when one is known. */
  private async loadBanks(): Promise<TransferBank[]> {
    const [banks, logos] = await Promise.all([
      this.loadBankList(),
      this.loadLogos(),
    ]);
    return banks.map((bank) => ({
      ...bank,
      // BridgePay's own entry wears BridgePay's mark in the app.
      logo_url: bank.is_bridgepay ? null : logoFor(bank, logos),
    }));
  }

  /**
   * The public logo directory, indexed. Never fails a request: without it
   * the banks are listed without logos.
   */
  private async loadLogos(): Promise<BankLogoIndex> {
    const url =
      this.configService.get<string>('BANK_LOGOS_URL') ??
      DEFAULT_BANK_LOGOS_URL;
    if (!url) return NO_LOGOS; // switched off
    const cached = this.logoCache;
    if (
      cached &&
      Date.now() - cached.at < (cached.ok ? LOGOS_CACHE_MS : LOGOS_RETRY_MS)
    ) {
      return cached.index;
    }
    try {
      const { data } = await axios.get<BankLogoEntry[]>(url, {
        timeout: LOGOS_TIMEOUT_MS,
      });
      const index = indexBankLogos(Array.isArray(data) ? data : []);
      this.logoCache = { at: Date.now(), ok: true, index };
      return index;
    } catch (err) {
      this.logger.warn(
        `Bank logos unavailable: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.logoCache = { at: Date.now(), ok: false, index: NO_LOGOS };
      return NO_LOGOS;
    }
  }

  private async loadBankList(): Promise<Omit<TransferBank, 'logo_url'>[]> {
    if (this.bankCache && Date.now() - this.bankCache.at < BANKS_CACHE_MS) {
      return this.bankCache.banks;
    }

    let raw: ReadonlyArray<{ code: string; name: string }>;
    if (this.isSafeHavenMocked()) {
      raw = MOCK_BANKS;
    } else {
      try {
        raw = (await this.safeHavenService.transfers().getBanks()).map((b) => ({
          code: b.bankCode,
          name: b.name,
        }));
      } catch (err) {
        this.logger.error('Could not load the bank list from SafeHaven', err);
        throw new ProviderException(
          'We couldn’t load the list of banks. Please try again.',
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'transfers.getBanks',
        );
      }
    }

    const bridgepayCode = this.bridgepayBankCode();
    const seen = new Set<string>();
    const banks: Omit<TransferBank, 'logo_url'>[] = [];
    for (const bank of raw) {
      if (!bank.code || seen.has(bank.code) || bank.code === bridgepayCode) {
        continue;
      }
      seen.add(bank.code);
      banks.push({ code: bank.code, name: bank.name, is_bridgepay: false });
    }
    banks.sort((a, b) => a.name.localeCompare(b.name));
    if (bridgepayCode) {
      banks.unshift({
        code: bridgepayCode,
        name: BRIDGEPAY_BANK_NAME,
        is_bridgepay: true,
      });
    }

    this.bankCache = { at: Date.now(), banks };
    return banks;
  }

  private isSafeHavenMocked(): boolean {
    return this.configService.get<string>('SAFEHAVEN_MOCK_ENABLED') === 'true';
  }
}
