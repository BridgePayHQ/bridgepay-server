import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'crypto';
import { Model } from 'mongoose';
import sharp from 'sharp';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { assertRole } from '../merchant-roles';
import { detectDocumentType } from '../documents';
import { MerchantsService } from './merchants.service';
import { MerchantDocumentStore } from './merchant-document-store';

/** Who may change the organisation's picture. */
const CAN_CHANGE_LOGO: readonly MerchantRole[] = [
  MerchantRole.OWNER,
  MerchantRole.ADMIN,
];

export const MAX_LOGO_BYTES = 5 * 1024 * 1024;
/** Stored square, big enough for a 3x avatar. */
const LOGO_SIZE_PX = 400;
/** Served from GET /merchant/logo/:merchantId/:file (see the controller). */
const LOGO_PATH = '/api/v1/merchant/logo';

export interface UploadedLogoFile {
  buffer: Buffer;
  size: number;
}

/**
 * The organisation's picture (the avatar on Home and in Settings). Cropped
 * to a square JPEG and kept in the same store as documents; every upload
 * gets a new file name, so a changed picture is never served from a cache.
 */
@Injectable()
export class MerchantLogoService {
  private readonly logger = new Logger(MerchantLogoService.name);

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly store: MerchantDocumentStore,
  ) {}

  async upload(
    staffId: string,
    file: UploadedLogoFile | undefined,
  ): Promise<{ logo_url: string }> {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_CHANGE_LOGO, "change the organisation's picture");
    if (!file || file.size === 0) {
      throw new BadRequestException('Choose a photo to upload.');
    }
    if (file.size > MAX_LOGO_BYTES) {
      throw new BadRequestException(
        'The photo is too large. The limit is 5 MB.',
      );
    }
    const type = detectDocumentType(file.buffer);
    if (!type || !type.mime.startsWith('image/')) {
      throw new BadRequestException('Upload a photo (JPG, PNG or WebP).');
    }

    let square: Buffer;
    try {
      square = await sharp(file.buffer)
        .rotate() // honour the phone's orientation tag
        .resize(LOGO_SIZE_PX, LOGO_SIZE_PX, { fit: 'cover' })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch {
      throw new BadRequestException(
        'That photo couldn’t be read. Try another.',
      );
    }

    const merchantId = merchant._id.toString();
    const fileName = `${randomUUID()}.jpg`;
    await this.store.put(this.key(merchantId, fileName), square, 'image/jpeg');
    const logoUrl = `${LOGO_PATH}/${merchantId}/${fileName}`;
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      { $set: { logo_url: logoUrl } },
    );
    this.logger.log(`${merchant.name} changed its picture`);
    return { logo_url: logoUrl };
  }

  async remove(staffId: string): Promise<{ logo_url: null }> {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_CHANGE_LOGO, "change the organisation's picture");
    await this.merchantModel.updateOne(
      { _id: merchant._id },
      { $set: { logo_url: null } },
    );
    return { logo_url: null };
  }

  /** The image for GET /merchant/logo/:merchantId/:file. */
  async read(merchantId: string, fileName: string): Promise<Buffer> {
    if (
      !/^[a-f0-9]{24}$/.test(merchantId) ||
      !/^[a-f0-9-]{36}\.jpg$/.test(fileName)
    ) {
      throw new NotFoundException('Picture not found');
    }
    try {
      return await this.store.get(this.key(merchantId, fileName));
    } catch {
      throw new NotFoundException('Picture not found');
    }
  }

  private key(merchantId: string, fileName: string): string {
    return `merchant-logos/${merchantId}/${fileName}`;
  }
}
