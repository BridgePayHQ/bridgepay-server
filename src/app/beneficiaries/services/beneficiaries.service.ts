import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import {
  Beneficiary,
  BeneficiaryDocument,
  BeneficiaryKind,
} from '../schemas/beneficiary.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { StorageService } from '@common/storage/storage.service';
import { logoFor } from '../../merchants/bank-logos';
import { ListBeneficiariesDto } from '../dtos/beneficiaries.dto';

export interface BeneficiaryView {
  id: string;
  kind: BeneficiaryKind;
  /** Pass this to POST /transfers/resolve (with bank_code for bank recipients). */
  identifier: string;
  account_number: string;
  account_name: string;
  bank_code: string;
  bank_name: string;
  /** Bank logo path on this server, bank recipients only. */
  logo_url: string | null;
  recipient_username: string | null;
  /** Fresh pre-signed URL of a BridgePay recipient's profile picture. */
  avatar_url: string | null;
  is_favourite: boolean;
  last_sent_at: Date | null;
  transfer_count: number;
}

type BeneficiaryKey = Pick<
  Beneficiary,
  'user_id' | 'kind' | 'bank_code' | 'account_number'
>;

type BeneficiaryFields = Pick<
  Beneficiary,
  'account_name' | 'bank_name' | 'recipient_user_id' | 'recipient_username'
>;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Recent and favourite recipients for consumer transfers. Every transfer
 * that is sent saves its recipient; the user can favourite or remove them.
 */
@Injectable()
export class BeneficiariesService {
  private readonly logger = new Logger(BeneficiariesService.name);

  constructor(
    @InjectModel(Beneficiary.name)
    private readonly beneficiaryModel: Model<BeneficiaryDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly storageService: StorageService,
  ) {}

  async list(userId: string, dto: ListBeneficiariesDto): Promise<BeneficiaryView[]> {
    const tab = dto.tab ?? 'recents';
    const filter: FilterQuery<BeneficiaryDocument> = { user_id: userId, kind: dto.kind };

    if (tab === 'favourites') {
      filter.is_favourite = true;
    } else {
      filter.last_sent_at = { $ne: null };
    }

    const q = dto.q?.trim();
    if (q) {
      const re = new RegExp(escapeRegex(q.replace(/^@/, '')), 'i');
      filter.$or = [
        { account_name: re },
        { account_number: re },
        { recipient_username: re },
        { bank_name: re },
      ];
    }

    const saved = await this.beneficiaryModel
      .find(filter)
      .sort(tab === 'favourites' ? { favourited_at: -1 } : { last_sent_at: -1 })
      .limit(dto.limit ?? 50)
      .lean();

    const avatars = await this.avatarsFor(
      saved.map((b) => b.recipient_user_id).filter((id): id is string => !!id),
    );

    return saved.map((b) => ({
      id: String(b._id),
      kind: b.kind,
      identifier: b.account_number,
      account_number: b.account_number,
      account_name: b.account_name,
      bank_code: b.bank_code,
      bank_name: b.bank_name,
      logo_url:
        b.kind === BeneficiaryKind.BANK
          ? logoFor({ code: b.bank_code, name: b.bank_name })
          : null,
      recipient_username: b.recipient_username,
      avatar_url: b.recipient_user_id ? (avatars.get(b.recipient_user_id) ?? null) : null,
      is_favourite: b.is_favourite,
      last_sent_at: b.last_sent_at,
      transfer_count: b.transfer_count,
    }));
  }

  async setFavourite(userId: string, id: string, isFavourite: boolean) {
    const updated = Types.ObjectId.isValid(id)
      ? await this.beneficiaryModel.findOneAndUpdate(
          { _id: id, user_id: userId },
          {
            $set: {
              is_favourite: isFavourite,
              favourited_at: isFavourite ? new Date() : null,
            },
          },
          { new: true },
        )
      : null;
    if (!updated) throw new NotFoundException('Beneficiary not found');
    return { id: String(updated._id), is_favourite: updated.is_favourite };
  }

  /**
   * Favourite (or unfavourite) the recipient of one of the user's transfers.
   * Used from the success screen, so it works even if the automatic save of
   * that transfer's recipient hadn't happened.
   */
  async setFavouriteFromTransaction(
    userId: string,
    transactionId: string,
    isFavourite: boolean,
  ) {
    const tx = await this.transactionModel.findOne({ _id: transactionId, user_id: userId });
    const parsed = tx ? this.fromTransaction(tx) : null;
    if (!tx || !parsed) throw new NotFoundException('Transfer not found');

    const updated = await this.beneficiaryModel.findOneAndUpdate(
      parsed.key,
      {
        $set: {
          ...parsed.fields,
          is_favourite: isFavourite,
          favourited_at: isFavourite ? new Date() : null,
        },
        $setOnInsert: {
          last_sent_at: tx.created_at ?? new Date(),
          transfer_count: 1,
        },
      },
      { upsert: true, new: true },
    );
    return { id: String(updated._id), is_favourite: updated.is_favourite };
  }

  async remove(userId: string, id: string): Promise<{ removed: true }> {
    const result = Types.ObjectId.isValid(id)
      ? await this.beneficiaryModel.deleteOne({ _id: id, user_id: userId })
      : { deletedCount: 0 };
    if (result.deletedCount === 0) {
      throw new NotFoundException('Beneficiary not found');
    }
    return { removed: true };
  }

  /**
   * Saves (or refreshes) the recipient of a transfer that was sent. Best
   * effort: a transfer never fails because its recipient couldn't be saved.
   */
  async remember(transactionId: string): Promise<void> {
    try {
      const tx = await this.transactionModel.findById(transactionId);
      if (!tx || tx.status === TransactionStatus.FAILED) return;
      const parsed = this.fromTransaction(tx);
      if (!parsed) return;

      await this.beneficiaryModel.updateOne(
        parsed.key,
        {
          $set: {
            ...parsed.fields,
            last_sent_at: tx.created_at ?? new Date(),
          },
          $inc: { transfer_count: 1 },
          $setOnInsert: { is_favourite: false, favourited_at: null },
        },
        { upsert: true },
      );
    } catch (err) {
      this.logger.warn(
        `Couldn't save the recipient of transaction ${transactionId}: ${(err as Error).message}`,
      );
    }
  }

  private fromTransaction(
    tx: TransactionDocument,
  ): { key: BeneficiaryKey; fields: BeneficiaryFields } | null {
    const meta = (tx.meta ?? {}) as Record<string, unknown>;
    const accountNumber = (meta.account_number as string | undefined) ?? '';
    const accountName = (meta.recipient_name as string | undefined) ?? '';
    if (!accountNumber || !accountName) return null;

    if (tx.type === TransactionType.BANK_TRANSFER) {
      return {
        key: {
          user_id: tx.user_id,
          kind: BeneficiaryKind.BANK,
          bank_code: (meta.bank_code as string | undefined) ?? '',
          account_number: accountNumber,
        },
        fields: {
          account_name: accountName,
          bank_name: (meta.bank_name as string | undefined) ?? '',
          recipient_user_id: null,
          recipient_username: null,
        },
      };
    }

    if (tx.type === TransactionType.BOOK_TRANSFER) {
      return {
        key: {
          user_id: tx.user_id,
          kind: BeneficiaryKind.BRIDGEPAY,
          bank_code: '',
          account_number: accountNumber,
        },
        fields: {
          account_name: accountName,
          bank_name: 'BridgePay',
          recipient_user_id: tx.recipient_id ?? null,
          recipient_username: (meta.recipient_username as string | null | undefined) ?? null,
        },
      };
    }

    return null;
  }

  /** Recipient user id → fresh profile picture URL (stored URLs expire after 7 days). */
  private async avatarsFor(userIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    const ids = [...new Set(userIds)].filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return map;

    const users = await this.userModel
      .find({ _id: { $in: ids } }, 'profilePicture')
      .lean();

    await Promise.all(
      users.map(async (u) => {
        const key = (u.profilePicture as { key?: string } | undefined)?.key;
        if (!key) return;
        try {
          map.set(String(u._id), await this.storageService.getFileUrl(key));
        } catch {
          // No avatar is fine; the apps show a placeholder.
        }
      }),
    );
    return map;
  }
}
