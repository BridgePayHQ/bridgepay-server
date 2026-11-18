import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model } from 'mongoose';
import { BeneficiariesService } from './services/beneficiaries.service';
import { Beneficiary, BeneficiarySchema, BeneficiaryKind } from './schemas/beneficiary.schema';
import {
  Transaction,
  TransactionSchema,
  TransactionType,
  TransactionMode,
  TransactionDocument,
} from '../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { StorageService } from '@common/storage/storage.service';

describe('BeneficiariesService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: BeneficiariesService;
  let txModel: Model<TransactionDocument>;

  const USER = 'user-1';
  let seq = 0;

  const makeTx = (overrides: Partial<Record<string, unknown>> = {}) =>
    txModel.create({
      user_id: USER,
      amount: 100000,
      currency_code: 'NGN',
      reference: `BPT-DR-TEST-${++seq}`,
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.COMPLETED,
      meta: {
        account_number: '0123456789',
        recipient_name: 'ADA OBI',
        bank_code: '000013',
        bank_name: 'GTBank',
      },
      ...overrides,
    });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_beneficiaries_test')),
        MongooseModule.forFeature([
          { name: Beneficiary.name, schema: BeneficiarySchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: User.name, schema: UserSchema },
        ]),
      ],
      providers: [
        BeneficiariesService,
        { provide: StorageService, useValue: { getFileUrl: jest.fn(async (k: string) => `https://signed/${k}`) } },
      ],
    }).compile();
    service = moduleRef.get(BeneficiariesService);
    txModel = moduleRef.get(getModelToken(Transaction.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    await moduleRef.get<Model<unknown>>(getModelToken(Beneficiary.name)).deleteMany({});
  });

  it('saves each sent transfer once per recipient and lists most recent first', async () => {
    const first = await makeTx();
    await service.remember(first._id.toString());
    await service.remember((await makeTx())._id.toString());
    await service.remember(
      (await makeTx({ meta: { account_number: '9999999999', recipient_name: 'BOLA ADE', bank_code: '000014', bank_name: 'Access' } }))._id.toString(),
    );

    const recents = await service.list(USER, { kind: BeneficiaryKind.BANK });
    expect(recents.map((r) => r.account_name)).toEqual(['BOLA ADE', 'ADA OBI']);
    expect(recents[1].transfer_count).toBe(2);
    expect(recents[1].identifier).toBe('0123456789');
    expect(await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY })).toEqual([]);
  });

  it('ignores failed transfers', async () => {
    const failed = await makeTx({ status: TransactionStatus.FAILED });
    await service.remember(failed._id.toString());
    expect(await service.list(USER, { kind: BeneficiaryKind.BANK })).toEqual([]);
  });

  it('favourites from a transaction, toggles, searches and removes', async () => {
    const book = await makeTx({
      type: TransactionType.BOOK_TRANSFER,
      recipient_id: 'recipient-1',
      meta: { account_number: '8000000001', recipient_name: 'CHIDI OKE', recipient_username: '@chidi' },
    });
    // Favouriting works even before (or without) the automatic save.
    const fav = await service.setFavouriteFromTransaction(USER, book._id.toString(), true);
    expect(fav.is_favourite).toBe(true);
    await service.remember(book._id.toString());

    const favourites = await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY, tab: 'favourites' });
    expect(favourites).toHaveLength(1);
    expect(favourites[0]).toMatchObject({ account_name: 'CHIDI OKE', recipient_username: '@chidi', is_favourite: true });

    expect(await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY, q: 'chid' })).toHaveLength(1);
    expect(await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY, q: 'nobody' })).toHaveLength(0);

    await service.setFavourite(USER, fav.id, false);
    expect(await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY, tab: 'favourites' })).toHaveLength(0);

    await expect(service.remove('someone-else', fav.id)).rejects.toThrow('Beneficiary not found');
    await service.remove(USER, fav.id);
    expect(await service.list(USER, { kind: BeneficiaryKind.BRIDGEPAY })).toHaveLength(0);
  });

  it("refuses another user's transaction", async () => {
    const tx = await makeTx({ user_id: 'someone-else' });
    await expect(service.setFavouriteFromTransaction(USER, tx._id.toString(), true)).rejects.toThrow('Transfer not found');
  });
});
