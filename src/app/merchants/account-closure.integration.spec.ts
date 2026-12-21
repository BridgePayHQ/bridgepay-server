/**
 * Deleting merchant accounts against a real (in-memory) MongoDB: a staff
 * login is switched off at once, released after the grace period, and its
 * identity record kept for the AML period; an owner's closure needs ₦0
 * everywhere and operations' confirmation.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { RefreshTokenService } from '../auth/services/refresh-token.service';
import { SessionService } from '../security/services/session.service';
import {
  Merchant,
  MerchantSchema,
  MerchantStatus,
} from './schemas/merchant.schema';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserSchema,
} from './schemas/merchant-user.schema';
import {
  Purpose,
  PurposeSchema,
  PurposeStatus,
} from './schemas/purpose.schema';
import { Withdrawal, WithdrawalSchema } from './schemas/withdrawal.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditSchema,
} from './schemas/merchant-pending-credit.schema';
import {
  MerchantDeviceCredential,
  MerchantDeviceCredentialSchema,
} from './schemas/merchant-device-credential.schema';
import { MerchantAccountClosureService } from './services/merchant-account-closure.service';
import {
  MerchantFeeSweep,
  MerchantFeeSweepSchema,
} from './schemas/merchant-fee-sweep.schema';
import { MerchantsService } from './services/merchants.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { IdentityDuplicatesService } from '../identity-duplicates/identity-duplicates.service';

jest.setTimeout(60_000);
const DAY = 24 * 60 * 60 * 1_000;

describe('MerchantAccountClosureService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantAccountClosureService;
  let users: Model<MerchantUser>;
  let merchants: Model<Merchant>;
  let purposes: Model<Purpose>;
  const merchantId = new Types.ObjectId();
  const ownerId = new Types.ObjectId();
  const staffId = new Types.ObjectId();
  const revoked: string[] = [];
  const notify = jest.fn();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_closure_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: MerchantUser.name, schema: MerchantUserSchema },
          { name: Purpose.name, schema: PurposeSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          {
            name: MerchantPendingCredit.name,
            schema: MerchantPendingCreditSchema,
          },
          {
            name: MerchantDeviceCredential.name,
            schema: MerchantDeviceCredentialSchema,
          },
          { name: MerchantFeeSweep.name, schema: MerchantFeeSweepSchema },
        ]),
      ],
      providers: [
        { provide: IdentityDuplicatesService, useValue: { assertIdentityNumberFree: jest.fn(), assertPhoneFree: jest.fn(), remember: jest.fn(), forget: jest.fn() } },
        MerchantAccountClosureService,
        {
          provide: MerchantsService,
          useValue: {
            // The password is checked for real elsewhere; "wrong" fails here.
            verifyPassword: async (id: string, password: string) => {
              if (password === 'wrong')
                throw new Error('That password is incorrect.');
              return users.findById(id);
            },
            getContext: async (id: string) => ({
              staff: await users.findById(id),
              merchant: await merchants.findById(merchantId),
            }),
          },
        },
        { provide: MerchantNotificationsService, useValue: { notify } },
        {
          provide: RefreshTokenService,
          useValue: { revokeAllForUser: (id: string) => revoked.push(id) },
        },
        {
          provide: SessionService,
          useValue: { revokeAllSessionsForUser: () => Promise.resolve() },
        },
        { provide: ConfigService, useValue: { get: () => undefined } },
      ],
    }).compile();
    service = moduleRef.get(MerchantAccountClosureService);
    users = moduleRef.get(getModelToken(MerchantUser.name));
    merchants = moduleRef.get(getModelToken(Merchant.name));
    purposes = moduleRef.get(getModelToken(Purpose.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    revoked.length = 0;
    notify.mockReset();
    await Promise.all([
      users.collection.deleteMany({}),
      merchants.collection.deleteMany({}),
      purposes.collection.deleteMany({}),
    ]);
    await merchants.collection.insertOne({
      _id: merchantId,
      name: 'Ada Stores',
      status: MerchantStatus.ACTIVE,
      registration_number: 'RC1',
      closure_requested_at: null,
      closed_at: null,
    });
    const person = (id: Types.ObjectId, role: MerchantRole, email: string) => ({
      _id: id,
      merchant_id: merchantId.toString(),
      email,
      password: 'x',
      firstname: 'Ada',
      lastname: 'Obi',
      phone: { country_code: '+234', number: '8012345678' },
      identity_number: '22222222222',
      dob: '01-01-1990',
      role,
      is_deactivated: false,
      login_released_at: null,
      purged_at: null,
    });
    await users.collection.insertMany([
      person(ownerId, MerchantRole.OWNER, 'owner@ada.ng'),
      person(staffId, MerchantRole.TREASURER, 'treasurer@ada.ng'),
    ]);
    await purposes.collection.insertOne({
      merchant_id: merchantId.toString(),
      name: 'General',
      status: PurposeStatus.ACTIVE,
      balance_kobo: 0,
    });
  });

  it('a staff member is signed out at once and kept on record for 5 years', async () => {
    const result = await service.deleteMyAccount(
      staffId.toString(),
      'Secret123',
    );
    expect(result.outcome).toBe('deleted');
    expect(revoked).toContain(staffId.toString());

    const after = await users.findById(staffId).lean();
    expect(after).toMatchObject({ is_deactivated: true });
    const daysKept =
      (after!.records_purge_after!.getTime() - after!.deleted_at!.getTime()) /
      DAY;
    expect(daysKept).toBe(1_826);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'A team member deleted their account' }),
    );
  });

  it('after the grace period the email is freed but the identity stays', async () => {
    await service.deleteMyAccount(staffId.toString(), 'Secret123');
    expect(
      await service.releaseDueLogins(new Date(Date.now() + 10 * DAY)),
    ).toBe(0);
    expect(
      await service.releaseDueLogins(new Date(Date.now() + 31 * DAY)),
    ).toBe(1);

    const after = await users
      .findById(staffId)
      .select('+archived_email +identity_number')
      .lean();
    expect(after!.email).toMatch(/@deleted\.bridgepay\.invalid$/);
    expect(after).toMatchObject({
      archived_email: 'treasurer@ada.ng',
      firstname: 'Ada',
      identity_number: '22222222222',
      dob: '01-01-1990',
    });
    // Nothing is anonymised before the record-keeping period ends.
    expect(
      await service.purgeDueRecords(new Date(Date.now() + 4 * 365 * DAY)),
    ).toBe(0);
  });

  it('after 5 years the identity details are anonymised, the record kept', async () => {
    await service.deleteMyAccount(staffId.toString(), 'Secret123');
    expect(
      await service.purgeDueRecords(new Date(Date.now() + 1_827 * DAY)),
    ).toBe(1);
    const after = await users
      .findById(staffId)
      .select('+archived_email +identity_number')
      .lean();
    expect(after).toMatchObject({
      firstname: 'Deleted',
      lastname: 'user',
      archived_email: null,
    });
    expect(after!.identity_number).toBeUndefined();
    expect(after!.phone).toBeUndefined();
    expect(after!.purged_at).toBeTruthy();
  });

  it('a wrong password deletes nothing', async () => {
    await expect(
      service.deleteMyAccount(staffId.toString(), 'wrong'),
    ).rejects.toThrow('incorrect');
    expect((await users.findById(staffId).lean())!.is_deactivated).toBe(false);
  });

  it('the owner asks to close; money left in a pocket blocks it', async () => {
    await purposes.updateOne({}, { $set: { balance_kobo: 5_000 } });
    await expect(
      service.deleteMyAccount(ownerId.toString(), 'Secret123'),
    ).rejects.toThrow('General still holds a balance');
    expect((await service.status(ownerId.toString())).blockers).toHaveLength(1);

    await purposes.updateOne({}, { $set: { balance_kobo: 0 } });
    const result = await service.deleteMyAccount(
      ownerId.toString(),
      'Secret123',
    );
    expect(result.outcome).toBe('closure_requested');
    // The owner keeps working until operations confirm.
    expect((await users.findById(ownerId).lean())!.is_deactivated).toBe(false);
  });

  it('operations confirm the closure: everyone is signed out, records kept', async () => {
    await service.deleteMyAccount(ownerId.toString(), 'Secret123');
    const closed = await service.confirmClosure(
      merchantId.toString(),
      'admin1',
    );
    expect(closed.status).toBe(MerchantStatus.DEACTIVATED);
    const logins = await users
      .find({ merchant_id: merchantId.toString() })
      .lean();
    expect(logins.every((u) => u.is_deactivated && u.records_purge_after)).toBe(
      true,
    );
    expect(revoked).toEqual(
      expect.arrayContaining([ownerId.toString(), staffId.toString()]),
    );
  });

  it('operations can restore within the grace period, not after', async () => {
    await service.deleteMyAccount(staffId.toString(), 'Secret123');
    await service.restoreStaff(staffId.toString(), 'admin1');
    expect((await users.findById(staffId).lean())!.is_deactivated).toBe(false);

    await service.deleteMyAccount(staffId.toString(), 'Secret123');
    await service.releaseDueLogins(new Date(Date.now() + 31 * DAY));
    await expect(
      service.restoreStaff(staffId.toString(), 'admin1'),
    ).rejects.toThrow('grace period has ended');
  });

  it('a closed organisation can be reopened with its team', async () => {
    await service.deleteMyAccount(ownerId.toString(), 'Secret123');
    await service.confirmClosure(merchantId.toString(), 'admin1');
    const reopened = await service.reopen(merchantId.toString(), 'admin1');
    expect(reopened).toEqual({
      status: MerchantStatus.ACTIVE,
      restored_logins: 2,
    });
    const logins = await users
      .find({ merchant_id: merchantId.toString() })
      .lean();
    expect(logins.every((u) => !u.is_deactivated)).toBe(true);
  });

  it('money left in a deleted pocket, or a move in flight, also blocks closing', async () => {
    await purposes.collection.insertOne({
      merchant_id: merchantId.toString(),
      name: 'Old Fund',
      status: PurposeStatus.DELETED,
      balance_kobo: 2_500,
    });
    await purposes.updateOne(
      { name: 'General' },
      { $set: { pending_moves: ['m:out'] } },
    );
    const { blockers } = await service.status(ownerId.toString());
    expect(blockers).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Old Fund'),
        expect.stringContaining('moving between your pockets'),
      ]),
    );
  });

  it('the owner can cancel, and operations can decline with a reason', async () => {
    await service.deleteMyAccount(ownerId.toString(), 'Secret123');
    await service.cancelClosure(ownerId.toString());
    expect(
      (await merchants.findById(merchantId).lean())!.closure_requested_at,
    ).toBeNull();

    await service.deleteMyAccount(ownerId.toString(), 'Secret123');
    await service.declineClosure(
      merchantId.toString(),
      'admin1',
      'A refund is still open.',
    );
    expect(
      (await merchants.findById(merchantId).lean())!.closure_requested_at,
    ).toBeNull();
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({
        title: 'Closure not completed',
        message: expect.stringContaining('A refund is still open.') as string,
      }),
    );
  });
});
