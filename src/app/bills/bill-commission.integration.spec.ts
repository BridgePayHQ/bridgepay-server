/**
 * The admin bill-commission report against a real (in-memory) MongoDB:
 * completed bills for a Lagos month, by type and provider, with the
 * commission recorded from SafeHaven's transaction records.
 */
import mongoose, { Model, Types } from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  Transaction,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { BillsService } from './services/bills.service';

jest.setTimeout(60_000);

type Args = ConstructorParameters<typeof BillsService>;

describe('BillsService.commissionSummary (integration)', () => {
  let mongod: MongoMemoryServer;
  let transactions: Model<Transaction>;
  let service: BillsService;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('bridgepay_bill_commission_test'));
    transactions = mongoose.model(Transaction.name, TransactionSchema);
    const unused = {} as never;
    service = new BillsService(
      unused as Args[0],
      unused as Args[1],
      transactions as unknown as Args[2],
      unused as Args[3],
      unused as Args[4],
      unused,
      unused,
      unused as Args[7],
      unused,
      unused,
      unused,
      unused,
    );
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  const bill = (fields: {
    at: string;
    amount: number;
    type?: string;
    provider?: string;
    status?: TransactionStatus;
    commission?: number;
    rate?: number;
  }) => ({
    _id: new Types.ObjectId(),
    user_id: 'user-1',
    amount: fields.amount,
    reference: `BPB-${new Types.ObjectId().toString()}`,
    type: TransactionType.BILL_PAYMENT,
    status: fields.status ?? TransactionStatus.COMPLETED,
    created_at: new Date(fields.at),
    meta: {
      bill: true,
      bill_type: fields.type ?? 'airtime',
      recipient_name: fields.provider ?? 'MTN',
      provider_commission:
        fields.rate === undefined ? null : { percentageAmount: fields.rate },
      ...(fields.commission === undefined
        ? {}
        : {
            provider_commission_kobo: fields.commission,
            provider_debited_kobo: fields.amount - fields.commission,
          }),
    },
  });

  it('adds up a Lagos month by type and provider, keeping unrecorded bills apart', async () => {
    await transactions.collection.insertMany([
      bill({ at: '2026-11-03T10:00:00Z', amount: 10_000, commission: 350, rate: 3.5 }),
      bill({ at: '2026-11-20T10:00:00Z', amount: 20_000, commission: 700, rate: 3.5 }),
      // Paid before recording started.
      bill({ at: '2026-11-02T10:00:00Z', amount: 5_000 }),
      bill({ at: '2026-11-10T10:00:00Z', amount: 50_000, type: 'data', provider: 'AIRTEL', commission: 0 }),
      // Not counted: failed, or outside November in Lagos (UTC+1).
      bill({ at: '2026-11-15T10:00:00Z', amount: 99_000, status: TransactionStatus.FAILED, commission: 9 }),
      bill({ at: '2026-10-31T22:30:00Z', amount: 77_000, commission: 7 }),
      // 30 Nov 23:30 UTC is 1 Dec in Lagos.
      bill({ at: '2026-11-30T23:30:00Z', amount: 88_000, commission: 8 }),
    ]);

    const report = await service.commissionSummary('2026-11');

    // 31 Oct 22:30 UTC is 31 Oct 23:30 in Lagos: October.
    expect(report.month).toBe('2026-11');
    expect(report.totals).toEqual({
      bills: 4,
      face_value_kobo: 85_000,
      recorded_bills: 3,
      commission_kobo: 1_050,
    });
    expect(report.providers).toEqual([
      {
        bill_type: 'airtime',
        provider: 'MTN',
        bills: 3,
        face_value_kobo: 35_000,
        recorded_bills: 2,
        recorded_face_value_kobo: 30_000,
        debited_kobo: 28_950,
        commission_kobo: 1_050,
        safehaven_rate_percent: 3.5,
      },
      {
        bill_type: 'data',
        provider: 'AIRTEL',
        bills: 1,
        face_value_kobo: 50_000,
        recorded_bills: 1,
        recorded_face_value_kobo: 50_000,
        debited_kobo: 50_000,
        commission_kobo: 0,
        safehaven_rate_percent: null,
      },
    ]);
  });
});
