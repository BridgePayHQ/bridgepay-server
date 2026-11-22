import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { AccountRecord } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Assistant,
  AssistantDocument,
} from '../../assistants/schemas/assistant.schema';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';

/** Pages of 100 read from SafeHaven per search (5,000 sub-accounts). */
const MAX_PAGES = 50;
/** Sub-accounts made this long before the organisation signed up still count. */
const CREATED_BEFORE_SIGNUP_MS = 24 * 60 * 60 * 1000;

export interface SafeHavenCandidate {
  safehaven_id: string;
  account_number: string;
  account_name: string;
  status: string | null;
  created_at: string | null;
  /** The account name contains the organisation's name (or the reverse). */
  name_matches: boolean;
}

/** Letters and digits only, lower case: "Grace Chapel Ltd." → "gracechapelltd". */
function simplify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * For organisations whose account SafeHaven created without giving us its
 * number: find it among SafeHaven's sub-accounts (read-only) and link it.
 * Nothing here asks SafeHaven to create anything.
 */
@Injectable()
export class MerchantCollectionAccountService {
  private readonly logger = new Logger(MerchantCollectionAccountService.name);

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly safeHavenService: SafeHavenService,
  ) {}

  /**
   * SafeHaven sub-accounts that could be this organisation's: made since
   * (about) its sign-up and not used by any BridgePay customer, assistant or
   * organisation. Name matches first.
   */
  async findCandidates(merchantId: string): Promise<{
    candidates: SafeHavenCandidate[];
    scanned: number;
    total: number | null;
    complete: boolean;
  }> {
    const merchant = await this.mustFind(merchantId);
    const since =
      new Date(merchant.created_at ?? 0).getTime() - CREATED_BEFORE_SIGNUP_MS;
    const orgName = simplify(merchant.name ?? '');

    const recent: AccountRecord[] = [];
    let scanned = 0;
    let total: number | null = null;
    let complete = false;
    for (let page = 0; page < MAX_PAGES; page++) {
      const result = await this.safeHavenService
        .accounts()
        .listAccounts({ page, limit: 100, isSubAccount: true });
      scanned += result.accounts.length;
      total = result.total ?? total;
      for (const a of result.accounts) {
        const created = a.createdAt ? new Date(a.createdAt).getTime() : null;
        if (a.isDeleted || !a.accountNumber) continue;
        if (created !== null && created < since) continue;
        recent.push(a);
      }
      const lastPage =
        result.accounts.length < 100 ||
        (result.pages != null && page + 1 >= result.pages);
      if (lastPage) {
        complete = true;
        break;
      }
    }

    const numbers = recent.map((a) => a.accountNumber);
    const used = new Set<string>([
      ...(
        await this.accountModel
          .find({ account_number: { $in: numbers } })
          .select('account_number')
          .lean()
      ).map((a) => a.account_number),
      ...(
        await this.merchantModel
          .find({ account_number: { $in: numbers } })
          .select('account_number')
          .lean()
      ).map((m) => m.account_number as string),
      ...(
        await this.assistantModel
          .find({ account_number: { $in: numbers } })
          .select('account_number')
          .lean()
      ).map((a) => a.account_number as string),
    ]);

    const candidates = recent
      .filter((a) => !used.has(a.accountNumber))
      .map((a): SafeHavenCandidate => {
        const name = simplify(a.accountName ?? '');
        return {
          safehaven_id: a._id,
          account_number: a.accountNumber,
          account_name: a.accountName ?? '',
          status: typeof a.status === 'string' ? a.status : null,
          created_at: a.createdAt ?? null,
          name_matches:
            !!orgName &&
            !!name &&
            (name.includes(orgName) || orgName.includes(name)),
        };
      })
      .sort(
        (x, y) =>
          Number(y.name_matches) - Number(x.name_matches) ||
          (x.created_at ?? '').localeCompare(y.created_at ?? ''),
      );

    return { candidates, scanned, total, complete };
  }

  /**
   * Link a sub-account SafeHaven already made. Read again from SafeHaven by
   * id, so only a real, unused sub-account can be linked.
   */
  async link(
    merchantId: string,
    safehavenId: string,
    adminId: string,
  ): Promise<{ account_number: string; account_name: string | null }> {
    const merchant = await this.mustFind(merchantId);
    if (merchant.account_number) {
      throw new ConflictException(
        `This organisation already has account ${merchant.account_number}.`,
      );
    }

    const account = await this.safeHavenService
      .accounts()
      .getAccount(safehavenId);
    if (!account?.accountNumber) {
      throw new BadRequestException(
        'SafeHaven has no account number for that account yet.',
      );
    }
    if (account.isDeleted || account.isSubAccount === false) {
      throw new BadRequestException(
        'That is not an open SafeHaven sub-account.',
      );
    }

    const number = account.accountNumber;
    const [customer, organisation, assistant] = await Promise.all([
      this.accountModel.exists({ account_number: number }),
      this.merchantModel.exists({
        account_number: number,
        _id: { $ne: merchant._id },
      }),
      this.assistantModel.exists({ account_number: number }),
    ]);
    if (customer || organisation || assistant) {
      throw new ConflictException(
        `Account ${number} already belongs to someone else on BridgePay.`,
      );
    }

    const updated = await this.merchantModel.updateOne(
      { _id: merchant._id, account_number: null },
      {
        $set: {
          safehaven_id: account._id ?? safehavenId,
          account_number: number,
          account_name: account.accountName ?? null,
          account_provision_error: null,
        },
      },
    );
    if (updated.modifiedCount !== 1) {
      throw new ConflictException(
        'This organisation got an account number in the meantime. Reload the page.',
      );
    }
    this.logger.log(
      `Admin ${adminId} linked SafeHaven account ${safehavenId} (${number}) to merchant ${merchantId}`,
    );
    return { account_number: number, account_name: account.accountName ?? null };
  }

  /**
   * Fix a mistyped CAC number before the account exists, then let the
   * retry job ask SafeHaven again within 10 minutes.
   */
  async correctRegistrationNumber(
    merchantId: string,
    value: string,
    reason: string,
    adminId: string,
  ): Promise<{ registration_number: string }> {
    const merchant = await this.mustFind(merchantId);
    if (merchant.account_number) {
      throw new ConflictException(
        'This organisation already has its account, so its CAC number can no longer be changed here.',
      );
    }
    const next = value.trim().toUpperCase();
    if (next === merchant.registration_number) {
      throw new BadRequestException('That is already the CAC number on record.');
    }
    if (
      await this.merchantModel.exists({
        registration_number: next,
        _id: { $ne: merchant._id },
      })
    ) {
      throw new ConflictException(
        'Another organisation is already registered with that CAC number.',
      );
    }

    await this.merchantModel.updateOne(
      { _id: merchant._id },
      {
        $set: {
          registration_number: next,
          // Ask SafeHaven again soon, from a clean count.
          account_provision_attempts: 0,
          account_provision_attempted_at: null,
          account_provision_error: null,
        },
        $push: {
          registration_number_changes: {
            from: merchant.registration_number,
            to: next,
            reason: reason.trim(),
            admin_id: adminId,
            at: new Date(),
          },
        },
      },
    );
    this.logger.log(
      `Admin ${adminId} changed merchant ${merchantId} CAC number ${merchant.registration_number} -> ${next}`,
    );
    return { registration_number: next };
  }

  private async mustFind(merchantId: string) {
    const merchant = await this.merchantModel
      .findById(merchantId)
      .lean<Merchant & { _id: MerchantDocument['_id']; created_at?: Date }>();
    if (!merchant) throw new NotFoundException('Organisation not found');
    return merchant;
  }
}
