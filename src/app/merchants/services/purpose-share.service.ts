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
import { bucketTerms } from '../organisation-terms';
import { PAY_LINK_FEE } from '../pay-link-payment';
import {
  isShareToken,
  newShareCode,
  newShareToken,
  payLinkUrl,
} from '../purpose-share';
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
   * percent.
   */
  instant_fee: { bps: number; min_kobo: number; max_kobo: number };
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
    private readonly merchantsService: MerchantsService,
    private readonly configService: ConfigService,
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
    return {
      url: payLinkUrl(
        this.configService.get<string>('PAY_LINK_BASE_URL'),
        purpose.share_token,
      ),
      code: purpose.share_code,
      name: purpose.name,
      organisation_name: merchant.name,
      account: this.account(merchant),
    };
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
      instant_fee: { ...PAY_LINK_FEE },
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

  private account(merchant: MerchantDocument) {
    return {
      number: merchant.account_number as string,
      name: merchant.account_name ?? merchant.name,
      bank: merchant.bank,
    };
  }
}
