import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Wallet, WalletDocument } from '../schemas/wallet.schema';

/**
 * Creating, reading and deleting wallet documents. Money is never written
 * here: every change to a wallet's balance goes through WalletLedgerService
 * (master/saved/held/owed, WALLET_BALANCE_MODEL.md).
 */
@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
  ) {}

  /**
   * A new wallet starts on the ledger model with everything at zero (its
   * SafeHaven sub-account is new and empty); the first sync reads it.
   */
  async createWallet(
    userId: string,
    options: { walletName?: string; currencyCode?: string } = {},
  ): Promise<WalletDocument> {
    const { walletName = 'Naira Wallet', currencyCode = 'NGN' } = options;

    const wallet = await this.walletModel.create({
      user_id: userId,
      wallet_name: walletName,
      currency_code: currencyCode,
      balance: 0,
      master_balance: 0,
      master_version: 1,
      saved_kobo: 0,
      held_kobo: 0,
      owed_kobo: 0,
      ledger_initialised_at: new Date(),
    });

    this.logger.log(`Wallet created for user ${userId}`);
    return wallet;
  }

  async findByUserId(
    userId: string,
    currencyCode = 'NGN',
  ): Promise<WalletDocument | null> {
    return this.walletModel.findOne({ user_id: userId, currency_code: currencyCode });
  }

  /**
   * Atomically increment the total_commission_earned counter (record-keeping).
   */
  async incrementTotalCommissionEarned(
    userId: string,
    amountKobo: number,
    currencyCode = 'NGN',
  ): Promise<WalletDocument | null> {
    return this.walletModel.findOneAndUpdate(
      { user_id: userId, currency_code: currencyCode },
      { $inc: { total_commission_earned: amountKobo } },
      { new: true },
    );
  }

  async deleteByUserId(userId: string): Promise<void> {
    await this.walletModel.deleteOne({ user_id: userId });
  }
}
