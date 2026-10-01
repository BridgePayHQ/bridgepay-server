/**
 * Saved recipients against a real (in-memory) MongoDB: a sent transfer
 * saves its account once, sending again refreshes it, and each
 * organisation only sees its own.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import {
  Withdrawal,
  WithdrawalKind,
  WithdrawalSchema,
  WithdrawalStatus,
} from './schemas/withdrawal.schema';
import {
  MerchantBeneficiary,
  MerchantBeneficiarySchema,
} from './schemas/merchant-beneficiary.schema';
import { MerchantRole } from './schemas/merchant-user.schema';
import { MerchantBeneficiariesService } from './services/merchant-beneficiaries.service';
import { MerchantsService } from './services/merchants.service';

jest.setTimeout(60_000);

describe('MerchantBeneficiariesService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantBeneficiariesService;
  let withdrawals: Model<Withdrawal>;
  let saved: Model<MerchantBeneficiary>;
  const merchantId = new Types.ObjectId().toString();
  const otherMerchant = new Types.ObjectId().toString();
  let currentMerchant = merchantId;
  let role = MerchantRole.TREASURER;

  const transfer = async (over: Record<string, unknown> = {}) => {
    const { insertedId } = await withdrawals.collection.insertOne({
      merchant_id: merchantId,
      purpose_id: 'p1',
      kind: WithdrawalKind.TRANSFER,
      status: WithdrawalStatus.PROCESSING,
      amount_kobo: 500_000,
      reference: `BPW-${new Types.ObjectId().toString()}`,
      idempotency_key: new Types.ObjectId().toString(),
      debited_at: new Date(),
      created_at: new Date(),
      beneficiary: {
        bank_name: 'Zenith Bank',
        bank_code: '000015',
        account_number: '1012345678',
        account_name: 'ADA OBI VENTURES',
      },
      ...over,
    });
    return insertedId.toString();
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_beneficiaries_test')),
        MongooseModule.forFeature([
          { name: Withdrawal.name, schema: WithdrawalSchema },
          { name: MerchantBeneficiary.name, schema: MerchantBeneficiarySchema },
        ]),
      ],
      providers: [
        MerchantBeneficiariesService,
        {
          provide: MerchantsService,
          useValue: {
            getContext: () =>
              Promise.resolve({
                staff: { role },
                merchant: { _id: { toString: () => currentMerchant } },
              }),
          },
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantBeneficiariesService);
    withdrawals = moduleRef.get(getModelToken(Withdrawal.name));
    saved = moduleRef.get(getModelToken(MerchantBeneficiary.name));
    await saved.syncIndexes();
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    currentMerchant = merchantId;
    role = MerchantRole.TREASURER;
    await withdrawals.deleteMany({});
    await saved.deleteMany({});
  });

  it('saves the account a transfer was sent to', async () => {
    await service.remember(await transfer());
    const list = await service.list('staff1');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      bank_code: '000015',
      bank_name: 'Zenith Bank',
      account_number: '1012345678',
      account_name: 'ADA OBI VENTURES',
      transfer_count: 1,
    });
  });

  it('sending again refreshes it instead of adding a copy, newest first', async () => {
    await service.remember(await transfer());
    await service.remember(
      await transfer({
        beneficiary: {
          bank_name: 'Safe Haven MFB',
          bank_code: '999240',
          account_number: '5010000001',
          account_name: 'OBI EZE',
        },
      }),
    );
    await service.remember(
      await transfer({ created_at: new Date(Date.now() + 1000) }),
    );

    const list = await service.list('staff1');
    expect(list.map((b) => b.account_name)).toEqual([
      'ADA OBI VENTURES',
      'OBI EZE',
    ]);
    expect(list[0].transfer_count).toBe(2);
  });

  it('skips payouts to the settlement account and transfers that never left', async () => {
    await service.remember(await transfer({ kind: WithdrawalKind.SETTLEMENT }));
    await service.remember(await transfer({ debited_at: null }));
    await service.remember(new Types.ObjectId().toString());
    expect(await service.list('staff1')).toHaveLength(0);
  });

  it('each organisation sees and removes only its own', async () => {
    await service.remember(await transfer());
    const [mine] = await service.list('staff1');

    currentMerchant = otherMerchant;
    expect(await service.list('staff2')).toHaveLength(0);
    await expect(service.remove('staff2', mine.id)).rejects.toThrow(
      'Saved recipient not found',
    );

    currentMerchant = merchantId;
    role = MerchantRole.APPROVER;
    await expect(service.remove('staff1', mine.id)).rejects.toThrow(
      'remove saved recipients',
    );
    role = MerchantRole.TREASURER;
    await service.remove('staff1', mine.id);
    expect(await service.list('staff1')).toHaveLength(0);
  });
});
