/**
 * Transfer requests against a real (in-memory) MongoDB: an approver asks,
 * someone who can send money approves or declines, and approving goes
 * through the normal transfer under the approver's passcode exactly once.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import {
  Withdrawal,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalQuoteSchema,
  WithdrawalSchema,
} from './schemas/withdrawal.schema';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserSchema,
} from './schemas/merchant-user.schema';
import { Purpose, PurposeSchema } from './schemas/purpose.schema';
import {
  TransferRequest,
  TransferRequestSchema,
  TransferRequestStatus,
} from './schemas/transfer-request.schema';
import { TransferRequestsService } from './services/transfer-requests.service';
import { MerchantTransfersService } from './services/merchant-transfers.service';
import { MerchantsService } from './services/merchants.service';
import {
  MerchantNotificationsService,
  type NotifyInput,
} from './services/merchant-notifications.service';
import { WithdrawalsService } from './services/withdrawals.service';

jest.setTimeout(60_000);

describe('TransferRequestsService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: TransferRequestsService;
  let transfers: MerchantTransfersService;
  let staffModel: Model<MerchantUser>;
  let quotes: Model<WithdrawalQuote>;
  let requests: Model<TransferRequest>;
  let purposes: Model<Purpose>;

  const merchantId = new Types.ObjectId().toString();
  const merchant = {
    _id: { toString: () => merchantId },
    name: 'Grace Assembly',
  };
  const notify = jest.fn<void, [NotifyInput]>();
  const sendTransfer = jest.fn();
  let ids: Record<'owner' | 'treasurer' | 'approver' | 'admin', string>;
  let purposeId: string;

  const addStaff = async (role: MerchantRole, firstname: string) => {
    const { insertedId } = await staffModel.collection.insertOne({
      merchant_id: merchantId,
      email: `${firstname.toLowerCase()}@x.com`,
      password: 'x',
      firstname,
      lastname: 'Test',
      role,
      is_deactivated: false,
      deleted_at: null,
      invited_at: null,
      invite_accepted_at: null,
    });
    return insertedId.toString();
  };

  /** What POST /merchant/transfers/quote leaves behind for a staff member. */
  const quoteFor = async (
    staffId: string,
    over: Record<string, unknown> = {},
  ) => {
    const { insertedId } = await quotes.collection.insertOne({
      merchant_id: merchantId,
      purpose_id: purposeId,
      staff_id: staffId,
      kind: WithdrawalKind.TRANSFER,
      amount_kobo: 2_500_000,
      fee_kobo: 2_500,
      total_debit_kobo: 2_502_500,
      beneficiary: {
        bank_name: 'Zenith Bank',
        bank_code: '000015',
        account_number: '1012345678',
        account_name: 'ADA OBI VENTURES',
      },
      narration: 'Hall rent',
      used: false,
      request_id: null,
      expires_at: new Date(Date.now() + 600_000),
      ...over,
    });
    return insertedId.toString();
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(
          mongod.getUri('bridgepay_transfer_requests_test'),
        ),
        MongooseModule.forFeature([
          { name: TransferRequest.name, schema: TransferRequestSchema },
          { name: WithdrawalQuote.name, schema: WithdrawalQuoteSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          { name: Purpose.name, schema: PurposeSchema },
          { name: MerchantUser.name, schema: MerchantUserSchema },
        ]),
      ],
      providers: [
        TransferRequestsService,
        {
          provide: MerchantsService,
          useFactory: (model: Model<MerchantUser>) => ({
            getContext: async (staffId: string) => ({
              staff: await model.findById(staffId),
              merchant,
            }),
          }),
          inject: [getModelToken(MerchantUser.name)],
        },
        { provide: MerchantNotificationsService, useValue: { notify } },
        {
          provide: WithdrawalsService,
          useValue: { blockerFor: () => null, create: sendTransfer },
        },
      ],
    }).compile();
    service = moduleRef.get(TransferRequestsService);
    staffModel = moduleRef.get(getModelToken(MerchantUser.name));
    quotes = moduleRef.get(getModelToken(WithdrawalQuote.name));
    requests = moduleRef.get(getModelToken(TransferRequest.name));
    purposes = moduleRef.get(getModelToken(Purpose.name));

    // Only create() and its helpers are exercised; pricing isn't.
    transfers = new MerchantTransfersService(
      {} as never,
      quotes as never,
      purposes as never,
      {} as never,
      moduleRef.get(MerchantsService),
      moduleRef.get(WithdrawalsService),
      {} as never,
      {} as never,
      undefined,
      service,
    );
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    await Promise.all(
      [staffModel, quotes, requests, purposes].map((m) =>
        (m as Model<unknown>).deleteMany({}),
      ),
    );
    notify.mockReset();
    sendTransfer.mockReset();
    ids = {
      owner: await addStaff(MerchantRole.OWNER, 'Ola'),
      admin: await addStaff(MerchantRole.ADMIN, 'Ade'),
      treasurer: await addStaff(MerchantRole.TREASURER, 'Tolu'),
      approver: await addStaff(MerchantRole.APPROVER, 'Bisi'),
    };
    const { insertedId } = await purposes.collection.insertOne({
      merchant_id: merchantId,
      name: 'Building fund',
      status: 'active',
      balance_kobo: 10_000_000,
    });
    purposeId = insertedId.toString();
  });

  const ask = async () =>
    service.create(ids.approver, {
      quote_id: await quoteFor(ids.approver),
      note: 'December rent',
    });

  it('an approver asks; everyone who can send money is told', async () => {
    const request = await ask();
    expect(request).toMatchObject({
      status: 'pending',
      amount_kobo: 2_500_000,
      purpose: { name: 'Building fund' },
      beneficiary: { account_name: 'ADA OBI VENTURES', account_last4: '5678' },
      note: 'December rent',
      requested_by: { name: 'Bisi Test' },
      requested_by_me: true,
      can_decide: false,
      can_cancel: true,
    });
    const told = notify.mock.calls.map(([n]) => n.staffId).sort();
    expect(told).toEqual([ids.owner, ids.admin, ids.treasurer].sort());
    expect(notify.mock.calls[0][0]).toMatchObject({
      title: 'Transfer waiting for approval',
      referenceType: 'transfer_request',
    });
    // The quote is used up: it can't be asked for twice.
    const again = await quotes.findOne({ staff_id: ids.approver });
    expect(again?.used).toBe(true);
  });

  it('only an approver asks', async () => {
    await expect(
      service.create(ids.treasurer, {
        quote_id: await quoteFor(ids.treasurer),
      }),
    ).rejects.toThrow(/send this transfer yourself/);
  });

  it('refuses a quote that belongs to someone else or is used', async () => {
    await expect(
      service.create(ids.approver, { quote_id: await quoteFor(ids.treasurer) }),
    ).rejects.toThrow(/expired or was already used/);
    await expect(
      service.create(ids.approver, {
        quote_id: await quoteFor(ids.approver, { used: true }),
      }),
    ).rejects.toThrow(/expired or was already used/);
  });

  it('shows the queue to deciders with can_decide', async () => {
    await ask();
    const [forTreasurer] = await service.list(ids.treasurer, 'pending');
    expect(forTreasurer).toMatchObject({ can_decide: true, can_cancel: false });
    const [forApprover] = await service.list(ids.approver, 'pending');
    expect(forApprover.can_decide).toBe(false);
  });

  it('declining tells the asker, with the reason', async () => {
    const request = await ask();
    notify.mockReset();
    const declined = await service.decline(
      ids.admin,
      request.id,
      'Paid already',
    );
    expect(declined).toMatchObject({
      status: 'declined',
      decline_reason: 'Paid already',
      decided_by: { name: 'Ade Test' },
    });
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        staffId: ids.approver,
        title: 'Transfer declined',
        message: expect.stringContaining('Reason: Paid already') as string,
      }),
    );
    await expect(service.decline(ids.owner, request.id)).rejects.toThrow(
      /was declined/,
    );
  });

  it('an approver cannot decide; only the asker cancels', async () => {
    const request = await ask();
    await expect(service.decline(ids.approver, request.id)).rejects.toThrow(
      /Super Admin, admin or treasurer/,
    );
    await expect(service.cancel(ids.owner, request.id)).rejects.toThrow(
      /Only the person who asked/,
    );
    const cancelled = await service.cancel(ids.approver, request.id);
    expect(cancelled.status).toBe('cancelled');
  });

  it('lapses after a week', async () => {
    const request = await ask();
    await requests.updateOne(
      { _id: request.id },
      { $set: { expires_at: new Date(Date.now() - 1000) } },
    );
    const [lapsed] = await service.list(ids.owner);
    expect(lapsed.status).toBe('expired');
  });

  describe('approving through the transfer', () => {
    const approvalQuote = async (requestId: string, staffId: string) =>
      quoteFor(staffId, { request_id: requestId });

    it('sends it once and marks it approved', async () => {
      const request = await ask();
      const transferId = new Types.ObjectId().toString();
      sendTransfer.mockResolvedValue({ id: transferId });
      notify.mockReset();

      const quoteId = await approvalQuote(request.id, ids.treasurer);
      await transfers.create(
        ids.treasurer,
        { quote_id: quoteId, pin: '1234' },
        'key-approve-1',
      );

      expect(sendTransfer).toHaveBeenCalledWith(
        ids.treasurer,
        { quote_id: quoteId, pin: '1234' },
        'key-approve-1',
        WithdrawalKind.TRANSFER,
      );
      const [approved] = await service.list(ids.approver);
      expect(approved).toMatchObject({
        status: 'approved',
        transfer_id: transferId,
        decided_by: { name: 'Tolu Test' },
      });
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          staffId: ids.approver,
          title: 'Transfer approved',
          referenceType: 'withdrawal',
          referenceId: transferId,
        }),
      );

      // The same confirmation retried passes through; a second approver can't.
      await transfers.create(
        ids.treasurer,
        { quote_id: quoteId, pin: '1234' },
        'key-approve-1',
      );
      const otherQuote = await approvalQuote(request.id, ids.admin);
      await expect(
        transfers.create(
          ids.admin,
          { quote_id: otherQuote, pin: '1234' },
          'key-approve-2',
        ),
      ).rejects.toThrow(/already approved/);
      expect(sendTransfer).toHaveBeenCalledTimes(2);
    });

    it('goes back in the queue when the confirmation fails', async () => {
      const request = await ask();
      sendTransfer.mockRejectedValue(new Error('Wrong passcode'));
      const quoteId = await approvalQuote(request.id, ids.owner);
      await expect(
        transfers.create(
          ids.owner,
          { quote_id: quoteId, pin: '0000' },
          'key-fail-1',
        ),
      ).rejects.toThrow('Wrong passcode');
      const stored = await requests.findById(request.id).lean();
      expect(stored).toMatchObject({
        status: TransferRequestStatus.PENDING,
        approval_key: null,
        decided_by: null,
      });
    });

    it('a confirmation that vanished is settled from its transfer', async () => {
      const request = await ask();
      await requests.updateOne(
        { _id: request.id },
        {
          $set: {
            status: TransferRequestStatus.APPROVING,
            approval_key: 'key-lost',
            approving_at: new Date(Date.now() - 11 * 60_000),
            decided_by: ids.admin,
          },
        },
      );
      const [released] = await service.list(ids.owner);
      expect(released.status).toBe('pending');
    });

    it('an ordinary quote sends without touching requests', async () => {
      sendTransfer.mockResolvedValue({ id: 'w1' });
      const quoteId = await quoteFor(ids.treasurer);
      await transfers.create(
        ids.treasurer,
        { quote_id: quoteId, pin: '1234' },
        'key-plain',
      );
      expect(sendTransfer).toHaveBeenCalledTimes(1);
      expect(await requests.countDocuments()).toBe(0);
    });
  });
});
