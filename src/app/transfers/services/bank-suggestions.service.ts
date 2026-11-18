import { createHash } from 'crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import Redis from 'ioredis';
import { Model } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { CacheService } from '@common/redis/cache.service';
import { REDIS_CLIENT } from '@common/redis/redis.constants';
import type { Bank } from '@common/http/safehaven/resources/transfers/transfers.resource';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { rankBankCandidates } from '../bank-suggestions.util';

const MAX_ENQUIRIES = 8;
const MAX_RESULTS = 6;
const ENQUIRY_TIMEOUT_MS = 6_000;
const RESULT_TTL_SECONDS = 10 * 60;
const BANK_LIST_TTL_SECONDS = 60 * 60;
const HOURLY_LOOKUPS_PER_USER = 20;
const HOUR_SECONDS = 60 * 60;
const BANK_LIST_KEY = 'transfers:bank-suggestions:banks';

export interface BankSuggestion {
  name: string;
  bank_code: string;
}

export interface BankSuggestionsResult {
  banks: BankSuggestion[];
  /** False when the check could not finish, so an empty list proves nothing. */
  verified: boolean;
}

const UNVERIFIED: BankSuggestionsResult = { banks: [], verified: false };

@Injectable()
export class BankSuggestionsService {
  private readonly logger = new Logger(BankSuggestionsService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly safeHavenService: SafeHavenService,
    private readonly cacheService: CacheService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  /**
   * Banks where this number is a real account. Account names and enquiry
   * sessions are deliberately not returned: the user picks a bank, then
   * /transfers/resolve confirms the name for that one bank.
   */
  async suggest(
    userId: string,
    accountNumber: string,
  ): Promise<BankSuggestionsResult> {
    try {
      const cacheKey = this.resultKey(userId, accountNumber);
      const cached = await this.cacheService.get(cacheKey);
      if (cached) return JSON.parse(cached) as BankSuggestionsResult;

      if (!(await this.consumeHourlyLookup(userId))) return UNVERIFIED;

      const [banks, usedBankCodes] = await Promise.all([
        this.getBanks(),
        this.getUsedBankCodes(userId, accountNumber),
      ]);
      const candidates = rankBankCandidates(
        accountNumber,
        banks,
        usedBankCodes,
      ).slice(0, MAX_ENQUIRIES);

      const result = await this.verifyCandidates(accountNumber, candidates);
      if (result.verified) {
        await this.cacheService.set(
          cacheKey,
          JSON.stringify(result),
          'EX',
          RESULT_TTL_SECONDS,
        );
      }
      return result;
    } catch (error) {
      // Never log the account number. The app keeps its local suggestions.
      this.logger.warn(
        `Bank suggestions unavailable: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      return UNVERIFIED;
    }
  }

  private async verifyCandidates(
    accountNumber: string,
    candidates: Bank[],
  ): Promise<BankSuggestionsResult> {
    const transfers = this.safeHavenService.transfers();
    const outcomes = await Promise.allSettled(
      candidates.map((bank) =>
        transfers.nameEnquiry(
          { bankCode: bank.bankCode, accountNumber },
          { timeoutMs: ENQUIRY_TIMEOUT_MS, probe: true },
        ),
      ),
    );

    const banks: BankSuggestion[] = [];
    let isComplete = true;
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        if (outcome.value?.accountName?.trim()) {
          const bank = candidates[index];
          banks.push({ name: bank.name, bank_code: bank.bankCode });
        }
      } else if (!(outcome.reason instanceof BadRequestException)) {
        // A 400 means "no such account"; anything else means we don't know.
        isComplete = false;
      }
    });

    return {
      banks: banks.slice(0, MAX_RESULTS),
      verified: isComplete || banks.length > 0,
    };
  }

  private getBanks(): Promise<Bank[]> {
    return this.cacheService.wrap(
      BANK_LIST_KEY,
      () => this.safeHavenService.transfers().getBanks(),
      BANK_LIST_TTL_SECONDS,
    );
  }

  private async getUsedBankCodes(
    userId: string,
    accountNumber: string,
  ): Promise<string[]> {
    const transactions = await this.transactionModel
      .find({
        user_id: userId,
        mode: TransactionMode.DEBIT,
        type: TransactionType.BANK_TRANSFER,
        status: TransactionStatus.COMPLETED,
        'meta.account_number': accountNumber,
      })
      .sort({ created_at: -1 })
      .limit(5)
      .select('meta.bank_code')
      .lean<{ meta?: { bank_code?: string } }[]>();

    return transactions.flatMap((tx) =>
      tx.meta?.bank_code ? [tx.meta.bank_code] : [],
    );
  }

  private async consumeHourlyLookup(userId: string): Promise<boolean> {
    const key = `transfers:bank-suggestions:limit:${userId}`;
    const count = await this.redis.incr(key);
    if (count === 1) await this.redis.expire(key, HOUR_SECONDS);
    return count <= HOURLY_LOOKUPS_PER_USER;
  }

  private resultKey(userId: string, accountNumber: string): string {
    const digest = createHash('sha256')
      .update(`${userId}:${accountNumber}`)
      .digest('hex');
    return `transfers:bank-suggestions:result:${digest}`;
  }
}
