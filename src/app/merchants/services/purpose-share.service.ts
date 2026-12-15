import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../schemas/donation.schema';
import { bucketTerms } from '../organisation-terms';
import { payLinkFeeTerms, type PayLinkFee } from '../pay-link-payment';
import { PricingService } from '../../pricing/pricing.service';
import {
  isShareToken,
  newShareCode,
  newShareToken,
  payLinkEmbedUrl,
  payLinkUrl,
  progressPercent,
} from '../purpose-share';
import { assertRole, CAN_MANAGE_PURPOSES } from '../merchant-roles';
import { MerchantsService } from './merchants.service';

/** Tries at a token and code nobody else has before giving up. */
const MAX_ATTEMPTS = 5;

/** What the public page shows. Nothing here is private to the organisation. */
export interface PublicPayLink {
  organisation: { name: string; logo_url: string | null };
  /** "pocket" for a business, "purpose" otherwise: the page's wording. */
  kind: 'pocket' | 'purpose';
  name: string;
  is_default: boolean;
  account: { number: string; name: string; bank: string };
  /** To put in the transfer's narration, so the money reaches this pocket. */
  code: string;
  /**
   * True when the page can ask for an account number made for one payment
   * (pay-link-payment.ts), which needs no narration.
   */
  instant_account: boolean;
  /**
   * The fee the payer pays on top when paying that way, so the page can
   * show it before asking for an account number. `bps` is hundredths of a
   * percent; `max_kobo` null means no cap. Set on the Pricing page.
   */
  instant_fee: PayLinkFee;
}

/**
 * What the box on an organisation's website shows. Only totals: no names,
 * no balance, nothing about what was taken out.
 */
export interface PublicPayLinkProgress {
  organisation: { name: string; logo_url: string | null };
  kind: 'pocket' | 'purpose';
  name: string;
  is_default: boolean;
  /** Payments received, so someone who paid twice counts twice. */
  contributors: number;
  /** What those payments came to. */
  raised_kobo: number;
  target_kobo: number | null;
  /** Whole percent of the target, rounded down; null without a target. */
  percent: number | null;
  ends_at: string | null;
  /** Where the box's button sends a payer. */
  pay_url: string;
}

/** What the organisation chose to show the public about a pocket. */
export interface PurposeProgressSettings {
  enabled: boolean;
  target_kobo: number | null;
  ends_at: string | null;
}

/**
 * A pocket's share link (see purpose-share.ts): made the first time someone
 * in the organisation asks for it, and the same link from then on.
 */
@Injectable()
export class PurposeShareService {
  private readonly logger = new Logger(PurposeShareService.name);

  constructor(
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly configService: ConfigService,
    private readonly pricing: PricingService,
  ) {}

  /** The link for one of the organisation's pockets. Any of its staff may share it. */
  async link(staffId: string, purposeId: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    if (merchant.status !== MerchantStatus.ACTIVE || !merchant.account_number) {
      throw new CustomException(
        'Your account number isn’t ready yet, so there is nothing to share.',
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (!Types.ObjectId.isValid(purposeId)) {
      throw new NotFoundException('Purpose not found');
    }
    const filter = {
      _id: purposeId,
      merchant_id: merchant._id.toString(),
      status: PurposeStatus.ACTIVE,
    };
    let purpose = await this.purposeModel.findOne(filter);
    if (!purpose) throw new NotFoundException('Purpose not found');

    for (let i = 0; !purpose.share_token && i < MAX_ATTEMPTS; i++) {
      try {
        // Only if it still has none: two phones asking at once get one link.
        await this.purposeModel.updateOne(
          { ...filter, share_token: null },
          { $set: { share_token: newShareToken(), share_code: newShareCode() } },
        );
      } catch (err) {
        // The token or the code is taken: draw again.
        if ((err as { code?: number })?.code !== 11000) throw err;
      }
      purpose = await this.purposeModel.findOne(filter);
      if (!purpose) throw new NotFoundException('Purpose not found');
    }
    if (!purpose.share_token || !purpose.share_code) {
      this.logger.error(`No share link could be made for purpose ${purposeId}`);
      throw new CustomException(
        'We couldn’t make the link. Please try again.',
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }
    const base = this.configService.get<string>('PAY_LINK_BASE_URL');
    return {
      url: payLinkUrl(base, purpose.share_token),
      /** To frame on the organisation's website; shows nothing until `progress.enabled`. */
      embed_url: payLinkEmbedUrl(base, purpose.share_token),
      progress: this.progressSettings(purpose),
      code: purpose.share_code,
      name: purpose.name,
      organisation_name: merchant.name,
      account: this.account(merchant),
    };
  }

  /**
   * Whether the public may see what a pocket has raised, with an optional
   * target and end date. Owners and admins only: it shows money to anyone
   * holding the link.
   */
  async setProgress(
    staffId: string,
    purposeId: string,
    input: { enabled: boolean; target_kobo?: number | null; ends_at?: string | null },
  ): Promise<PurposeProgressSettings> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(
      staff,
      CAN_MANAGE_PURPOSES,
      `change what a ${bucketTerms(merchant.type).one} shows`,
    );
    if (!Types.ObjectId.isValid(purposeId)) {
      throw new NotFoundException('Purpose not found');
    }
    const endsAt = input.ends_at ? new Date(input.ends_at) : null;
    if (endsAt && endsAt.getTime() <= Date.now()) {
      throw new CustomException(
        'Choose an end date that hasn’t passed.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const purpose = await this.purposeModel.findOneAndUpdate(
      {
        _id: purposeId,
        merchant_id: merchant._id.toString(),
        status: PurposeStatus.ACTIVE,
      },
      {
        $set: {
          progress_public: input.enabled,
          target_kobo: input.target_kobo ?? null,
          target_ends_at: endsAt,
        },
      },
      { new: true },
    );
    if (!purpose) throw new NotFoundException('Purpose not found');
    this.logger.log(
      `Purpose ${purposeId}: public progress ${input.enabled ? 'on' : 'off'} by staff ${staffId}`,
    );
    return this.progressSettings(purpose);
  }

  /**
   * The page behind a link. "Not found" for anything that shouldn't take
   * money: a token nobody has, a deleted pocket, an organisation that
   * isn't active. One answer for all of them, so a token can't be probed.
   */
  async publicLink(token: string): Promise<PublicPayLink> {
    const { purpose, merchant } = await this.resolve(token);
    return {
      organisation: { name: merchant.name, logo_url: merchant.logo_url ?? null },
      kind: bucketTerms(merchant.type).one as 'pocket' | 'purpose',
      name: purpose.name,
      is_default: purpose.is_default,
      account: this.account(merchant),
      code: purpose.share_code as string,
      instant_account:
        this.configService.get<string>('PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED') ===
          'true' &&
        Boolean(
          this.configService.get<string>('SAFEHAVEN_COLLECTION_ACCOUNT')?.trim(),
        ),
      instant_fee: payLinkFeeTerms(this.pricing.current().schedule),
    };
  }

  /**
   * What a pocket has raised, for the box on the organisation's website.
   * "Not found" unless the organisation turned it on, the same answer as
   * for a link that doesn't exist.
   */
  async publicProgress(token: string): Promise<PublicPayLinkProgress> {
    const { purpose, merchant } = await this.resolve(token);
    if (!purpose.progress_public) {
      throw new NotFoundException('This payment link is not available');
    }
    // Everything paid into the pocket, whichever way it came; a commission
    // BridgePay paid the organisation is not somebody contributing.
    const [total] = await this.donationModel.aggregate<{
      kobo: number;
      count: number;
    }>([
      {
        $match: {
          merchant_id: merchant._id.toString(),
          purpose_id: purpose._id.toString(),
          source: { $ne: DonationSource.COMMISSION },
        },
      },
      { $group: { _id: null, kobo: { $sum: '$amount_kobo' }, count: { $sum: 1 } } },
    ]);
    const raised = total?.kobo ?? 0;
    return {
      organisation: { name: merchant.name, logo_url: merchant.logo_url ?? null },
      kind: bucketTerms(merchant.type).one as 'pocket' | 'purpose',
      name: purpose.name,
      is_default: purpose.is_default,
      contributors: total?.count ?? 0,
      raised_kobo: raised,
      target_kobo: purpose.target_kobo ?? null,
      percent: progressPercent(raised, purpose.target_kobo),
      ends_at: purpose.target_ends_at?.toISOString() ?? null,
      pay_url: payLinkUrl(
        this.configService.get<string>('PAY_LINK_BASE_URL'),
        token,
      ),
    };
  }

  /** The pocket and organisation behind a link that may take money now. */
  async resolve(
    token: string,
  ): Promise<{ purpose: PurposeDocument; merchant: MerchantDocument }> {
    const gone = () => new NotFoundException('This payment link is not available');
    if (!isShareToken(token)) throw gone();
    const purpose = await this.purposeModel.findOne({
      share_token: token,
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose?.share_code) throw gone();
    const merchant = Types.ObjectId.isValid(purpose.merchant_id)
      ? await this.merchantModel.findById(purpose.merchant_id)
      : null;
    if (
      !merchant ||
      merchant.status !== MerchantStatus.ACTIVE ||
      !merchant.account_number
    ) {
      throw gone();
    }
    return { purpose, merchant };
  }

  private progressSettings(purpose: PurposeDocument): PurposeProgressSettings {
    return {
      enabled: Boolean(purpose.progress_public),
      target_kobo: purpose.target_kobo ?? null,
      ends_at: purpose.target_ends_at?.toISOString() ?? null,
    };
  }

  private account(merchant: MerchantDocument) {
    return {
      number: merchant.account_number as string,
      name: merchant.account_name ?? merchant.name,
      bank: merchant.bank,
    };
  }
}
