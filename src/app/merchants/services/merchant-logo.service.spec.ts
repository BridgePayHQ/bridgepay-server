import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import sharp from 'sharp';
import { Merchant } from '../schemas/merchant.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { MerchantLogoService } from './merchant-logo.service';
import { MerchantsService } from './merchants.service';
import { MerchantDocumentStore } from './merchant-document-store';

describe('MerchantLogoService', () => {
  const merchantId = new Types.ObjectId();
  let role = MerchantRole.OWNER;
  const stored = new Map<string, Buffer>();
  const merchantModel = { updateOne: jest.fn() };
  let service: MerchantLogoService;
  let png: Buffer;

  beforeAll(async () => {
    png = await sharp({
      create: { width: 800, height: 600, channels: 3, background: '#9244D4' },
    })
      .png()
      .toBuffer();
  });

  beforeEach(async () => {
    role = MerchantRole.OWNER;
    stored.clear();
    merchantModel.updateOne.mockReset();
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantLogoService,
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        {
          provide: MerchantsService,
          useValue: {
            getContext: () =>
              Promise.resolve({
                staff: { role },
                merchant: { _id: merchantId, name: 'Ada Stores' },
              }),
          },
        },
        {
          provide: MerchantDocumentStore,
          useValue: {
            put: (key: string, body: Buffer) => {
              stored.set(key, body);
              return Promise.resolve();
            },
            get: (key: string) =>
              stored.has(key)
                ? Promise.resolve(stored.get(key)!)
                : Promise.reject(new Error('missing')),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantLogoService);
  });

  it('stores a square JPEG and points the organisation at it', async () => {
    const { logo_url } = await service.upload('s1', {
      buffer: png,
      size: png.length,
    });

    expect(logo_url).toMatch(
      new RegExp(
        `^/api/v1/merchant/logo/${merchantId.toString()}/[a-f0-9-]{36}\\.jpg$`,
      ),
    );
    expect(merchantModel.updateOne).toHaveBeenCalledWith(
      { _id: merchantId },
      { $set: { logo_url } },
    );
    const file = logo_url.split('/').pop()!;
    const served = await service.read(merchantId.toString(), file);
    const meta = await sharp(served).metadata();
    expect(meta).toMatchObject({ format: 'jpeg', width: 400, height: 400 });
  });

  it('refuses anything that is not a photo, and staff who may not change it', async () => {
    const pdf = Buffer.from('%PDF-1.4 not a photo');
    await expect(
      service.upload('s1', { buffer: pdf, size: pdf.length }),
    ).rejects.toThrow('Upload a photo');
    role = MerchantRole.TREASURER;
    await expect(
      service.upload('s1', { buffer: png, size: png.length }),
    ).rejects.toThrow("change the organisation's picture");
    expect(stored.size).toBe(0);
  });

  it('serves only well-formed picture names', async () => {
    await expect(
      service.read(merchantId.toString(), '../../secret.pdf'),
    ).rejects.toThrow('Picture not found');
    await expect(service.read('nope', 'x.jpg')).rejects.toThrow(
      'Picture not found',
    );
  });
});
