import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { AuthException } from '@common/exceptions/auth.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  MIN_KYC_TIER,
  SavingsSettings,
  readSavingsSettings,
  savingsOpenFor,
} from '../savings-config';

export interface AccessOptions {
  /** The PIN the user typed. Every action in plan §1 D7 passes one. */
  pin?: string;
  /**
   * Money going into savings (new plan, deposit, turning auto-save on):
   * blocked by the kill switch, the allowlist and the KYC tier. Money
   * coming out is never blocked by these (plan §7 "Kill switch").
   */
  moneyIn?: boolean;
}

/**
 * Who may do what with savings. The server decides; the apps only hide
 * buttons (plan §1 D7, D10).
 */
@Injectable()
export class SavingsAccessService {
  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly configService: ConfigService,
  ) {}

  settings(): SavingsSettings {
    return readSavingsSettings(this.configService);
  }

  /** Whether this user sees savings and may put money in. */
  isOpenFor(userId: string): boolean {
    return savingsOpenFor(this.settings(), userId);
  }

  async assert(userId: string, opts: AccessOptions = {}): Promise<UserDocument> {
    const user = await this.userModel
      .findById(userId)
      .select('+transaction_pin');
    if (!user) throw new NotFoundException('User not found');

    if (user.status !== UserStatus.ACTIVE) {
      throw new CustomException(
        'Your account is not active. Please contact support.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.ACCOUNT_DISABLED,
      );
    }

    if (opts.moneyIn) {
      if (!this.isOpenFor(userId)) {
        throw new CustomException(
          'Savings is not available on your account yet.',
          HttpStatus.FORBIDDEN,
          ErrorCodes.SAVINGS_NOT_ENABLED,
        );
      }
      if ((user.tier ?? 0) < MIN_KYC_TIER) {
        throw new CustomException(
          'Verify your identity to start saving.',
          HttpStatus.FORBIDDEN,
          ErrorCodes.TIER_LIMIT_EXCEEDED,
        );
      }
    }

    if (opts.pin !== undefined) await this.checkPin(user, opts.pin);
    return user;
  }

  /**
   * Same check as transfers (TransfersService.confirmTransfer) and gifts.
   * NOTE: consumer PINs have no attempt counter today; when one is added
   * for transfers, call it from here too so savings share it (plan D7).
   */
  private async checkPin(user: UserDocument, pin: string): Promise<void> {
    if (!user.transaction_pin) {
      throw new CustomException(
        'Transaction PIN is not set. Please create a PIN first.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.PIN_REQUIRED,
      );
    }
    if (!(await bcrypt.compare(pin, user.transaction_pin))) {
      throw new AuthException(
        'Incorrect transaction PIN',
        ErrorCodes.INVALID_CREDENTIALS,
      );
    }
  }
}
