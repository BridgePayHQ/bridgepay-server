import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Wallet, WalletDocument } from '../schemas/wallet.schema';

@Injectable()
export class WalletService {
  private readonly logger = new Logger(WalletService.name);

  constructor(
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
  ) {}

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
   * Atomically debit a wallet using findOneAndUpdate with a balance guard.
   * Returns the updated wallet, or null if the wallet was not found or had
   * insufficient funds (the $gte guard prevents any debit in that case).
   */
  async atomicDebit(
    userId: string,
    amountKobo: number,
    currencyCode = 'NGN',
  ): Promise<WalletDocument | null> {
    return this.walletModel.findOneAndUpdate(
      { user_id: userId, currency_code: currencyCode, balance: { $gte: amountKobo } },
      { $inc: { balance: -amountKobo } },
      { new: true },
    );
  }

  /**
   * Force debit a wallet (e.g. for post-transaction provider charges).
   * Does not check the balance guard so the balance can go negative if needed.
   * Returns the updated wallet, or null if no matching wallet was found.
   */
  async forceDebit(
    userId: string,
    amountKobo: number,
    currencyCode = 'NGN',
  ): Promise<WalletDocument | null> {
    return this.walletModel.findOneAndUpdate(
      { user_id: userId, currency_code: currencyCode },
      { $inc: { balance: -amountKobo } },
      { new: true },
    );
  }

  /**
   * Atomically credit a wallet.
   * Returns the updated wallet, or null if no matching wallet was found.
   */
  async atomicCredit(
    userId: string,
    amountKobo: number,
    currencyCode = 'NGN',
  ): Promise<WalletDocument | null> {
    return this.walletModel.findOneAndUpdate(
      { user_id: userId, currency_code: currencyCode },
      { $inc: { balance: amountKobo } },
      { new: true },
    );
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
