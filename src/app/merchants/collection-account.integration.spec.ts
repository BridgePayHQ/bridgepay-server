/**
 * Retrying an organisation's collection account against a real (in-memory)
 * MongoDB: sign-up asks SafeHaven once, and when that fails the retry job
 * and the admin action ask again, with the same reference, never twice at
 * once, and with SafeHaven's error kept for operations.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { ConflictException } from '@nestjs/common';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { SafeHavenAuditLogService } from '../audit/safehaven-audit-log.service';
import {
  SafeHavenAuditLog,
  SafeHavenAuditLogSchema,
  SafeHavenOperationType,
} from '../audit/schemas/safehaven-audit-log.schema';
import { OtpService } from '../auth/services/otp.service';
import { RefreshTokenService } from '../auth/services/refresh-token.service';
import { SessionService } from '../security/services/session.service';
import { RegistrationSession } from '../auth/schemas/registration-session.schema';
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
import { Purpose } from './schemas/purpose.schema';
import { SafeHavenRefusedError } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Assistant,
  AssistantSchema,
} from '../assistants/schemas/assistant.schema';
import { MerchantCollectionAccountService } from './services/merchant-collection-account.service';
import {
  MAX_AUTO_PROVISION_ATTEMPTS,
  MerchantRegistrationService,
  retryDelayMs,
} from './services/merchant-registration.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReferralService } from '../referral/services/referral.service';
import { IdentityDuplicatesService } from '../identity-duplicates/identity-duplicates.service';
import { IdentityLookupLimitsService } from '../identity-duplicates/identity-lookup-limits.service';

jest.setTimeout(60_000);

const MINUTE = 60_000;

describe('MerchantRegistrationService collection account retries (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantRegistrationService;
  let merchants: Model<Merchant>;
  let users: Model<MerchantUser>;
  let auditLogs: Model<SafeHavenAuditLog>;
  const createCorporateSubAccount = jest.fn();
  const getAccount = jest.fn();
  const listAccounts = jest.fn();
  let finder: MerchantCollectionAccountService;
  let customerAccounts: Model<Account>;
  const config: Record<string, string> = { NODE_ENV: 'production' };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_collection_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: MerchantUser.name, schema: MerchantUserSchema },
          { name: SafeHavenAuditLog.name, schema: SafeHavenAuditLogSchema },
          { name: Account.name, schema: AccountSchema },
          { name: Assistant.name, schema: AssistantSchema },
        ]),
      ],
      providers: [
        { provide: IdentityLookupLimitsService, useValue: { reserveForSession: jest.fn().mockResolvedValue({ keys: [] }), releaseForSession: jest.fn(), assertCodeAttemptsLeft: jest.fn(), recordCodeFailure: jest.fn().mockResolvedValue(null) } },
        { provide: IdentityDuplicatesService, useValue: { assertIdentityNumberFree: jest.fn(), assertPhoneFree: jest.fn(), remember: jest.fn(), forget: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: ReferralService,
          useValue: { setupMerchantReferral: jest.fn().mockResolvedValue(undefined) },
        },
        MerchantRegistrationService,
        MerchantCollectionAccountService,
        { provide: getModelToken(RegistrationSession.name), useValue: {} },
        { provide: getModelToken(Purpose.name), useValue: {} },
        { provide: JwtService, useValue: {} },
        { provide: OtpService, useValue: {} },
        { provide: SessionService, useValue: {} },
        { provide: RefreshTokenService, useValue: {} },
        {
          provide: SafeHavenService,
          useValue: {
            accounts: () => ({
              createCorporateSubAccount,
              getAccount,
              listAccounts,
            }),
          },
        },
        SafeHavenAuditLogService,
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
      ],
    }).compile();
    service = moduleRef.get(MerchantRegistrationService);
    merchants = moduleRef.get(getModelToken(Merchant.name));
    users = moduleRef.get(getModelToken(MerchantUser.name));
    auditLogs = moduleRef.get(getModelToken(SafeHavenAuditLog.name));
    customerAccounts = moduleRef.get(getModelToken(Account.name));
    finder = moduleRef.get(MerchantCollectionAccountService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    createCorporateSubAccount.mockReset();
    getAccount.mockReset();
    listAccounts.mockReset();
    await customerAccounts.deleteMany({});
    await merchants.deleteMany({});
    await users.deleteMany({});
    await auditLogs.deleteMany({});
  });

  /** An organisation whose account SafeHaven didn't open at sign-up. */
  async function waitingOrganisation(
    fields: Record<string, unknown> = {},
    owner: Record<string, unknown> = {},
  ) {
    const merchantId = new Types.ObjectId();
    const ownerId = new Types.ObjectId();
    await users.collection.insertOne({
      _id: ownerId,
      merchant_id: merchantId.toString(),
      email: `owner-${ownerId.toString()}@gracechapel.org`,
      role: MerchantRole.OWNER,
      identity_type: 'BVN',
      identity_number: '22222222222',
      safehaven_identity_id: 'sh-identity-1',
      ...owner,
    });
    await merchants.collection.insertOne({
      _id: merchantId,
      name: 'Grace Chapel',
      email: 'owner@gracechapel.org',
      phone: { phone_country_code: '+234', phone_number: '8012345678' },
      registration_number: 'RC123456',
      owner_id: ownerId.toString(),
      status: MerchantStatus.PENDING_APPROVAL,
      account_number: null,
      account_reference: 'REF-AT-SIGNUP',
      account_provision_attempts: 1,
      account_provision_attempted_at: new Date(Date.now() - 5 * MINUTE),
      account_provision_error: 'SafeHaven timed out',
      ...fields,
    });
    return merchantId.toString();
  }

  /** The owner id of an organisation made by waitingOrganisation. */
  async function ownerOf(merchantId: string): Promise<string> {
    const m = await merchants.findById(merchantId).lean();
    return m!.owner_id;
  }

  /** Audit rows are written fire-and-forget: wait until they land. */
  async function auditRows(ownerId: string, count: number) {
    for (let i = 0; i < 50; i++) {
      const n = await auditLogs.countDocuments({ user_id: ownerId });
      if (n >= count) return;
      await new Promise((r) => setTimeout(r, 20));
    }
  }

  const opened = {
    accountNumber: '0123456789',
    accountName: 'Grace Chapel',
    _id: 'sh-account-1',
  };

  it('waits 10 minutes, then doubles the wait up to 6 hours', () => {
    expect(retryDelayMs(1)).toBe(10 * MINUTE);
    expect(retryDelayMs(2)).toBe(20 * MINUTE);
    expect(retryDelayMs(4)).toBe(80 * MINUTE);
    expect(retryDelayMs(10)).toBe(360 * MINUTE);
  });

  it('asks again once the wait is over, with the sign-up reference', async () => {
    const id = await waitingOrganisation();
    createCorporateSubAccount.mockResolvedValue(opened);

    expect(await service.retryMissingCollectionAccounts()).toBe(0);
    expect(createCorporateSubAccount).not.toHaveBeenCalled();

    const later = new Date(Date.now() + 6 * MINUTE);
    expect(await service.retryMissingCollectionAccounts(later)).toBe(1);
    expect(createCorporateSubAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        externalReference: 'REF-AT-SIGNUP',
        companyRegistrationNumber: 'RC123456',
        identityId: 'sh-identity-1',
        identityType: 'vID',
        phoneNumber: '+2348012345678',
      }),
    );

    const m = await merchants.findById(id).lean();
    expect(m?.account_number).toBe('0123456789');
    expect(m?.safehaven_id).toBe('sh-account-1');
    expect(m?.account_provision_error).toBeNull();
    expect(m?.account_provision_attempts).toBe(2);
  });

  it("keeps SafeHaven's error and counts the try when it fails again", async () => {
    const id = await waitingOrganisation({
      account_provision_attempted_at: new Date(Date.now() - 2 * MINUTE),
    });
    createCorporateSubAccount.mockRejectedValue(
      new Error('Company registration number is invalid'),
    );

    await expect(service.provisionCollectionAccount(id)).rejects.toThrow(
      'Company registration number is invalid',
    );
    const m = await merchants.findById(id).lean();
    expect(m?.account_number).toBeNull();
    expect(m?.account_provision_attempts).toBe(2);
    expect(m?.account_provision_error).toBe(
      'Company registration number is invalid',
    );
  });

  it('never asks SafeHaven twice at once', async () => {
    const id = await waitingOrganisation({
      account_provision_attempted_at: null,
    });
    createCorporateSubAccount.mockResolvedValue(opened);

    const results = await Promise.allSettled([
      service.provisionCollectionAccount(id),
      service.provisionCollectionAccount(id),
    ]);
    expect(createCorporateSubAccount).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toBeInstanceOf(ConflictException);
  });

  it('stops retrying on its own after the last automatic try; an admin can still ask', async () => {
    const id = await waitingOrganisation({
      account_provision_attempts: MAX_AUTO_PROVISION_ATTEMPTS,
      account_provision_attempted_at: new Date(Date.now() - 24 * 60 * MINUTE),
    });
    createCorporateSubAccount.mockResolvedValue(opened);

    expect(await service.retryMissingCollectionAccounts()).toBe(0);
    expect(createCorporateSubAccount).not.toHaveBeenCalled();

    await expect(service.provisionCollectionAccount(id)).resolves.toEqual({
      account_number: '0123456789',
      account_name: 'Grace Chapel',
    });
  });

  it('leaves closed organisations and ones that already have an account alone', async () => {
    await waitingOrganisation({ status: MerchantStatus.DEACTIVATED });
    const withAccount = await waitingOrganisation({
      account_number: '0999999999',
      registration_number: 'RC654321',
      email: 'office@hopechurch.org',
    });
    const later = new Date(Date.now() + 60 * MINUTE);

    expect(await service.retryMissingCollectionAccounts(later)).toBe(0);
    await expect(service.provisionCollectionAccount(withAccount)).resolves.toEqual(
      expect.objectContaining({ account_number: '0999999999' }),
    );
    expect(createCorporateSubAccount).not.toHaveBeenCalled();
  });

  it("explains, without calling SafeHaven, when the owner's identity is missing", async () => {
    const id = await waitingOrganisation(
      { account_provision_attempted_at: null },
      { safehaven_identity_id: null },
    );

    await expect(service.provisionCollectionAccount(id)).rejects.toThrow(
      /no verified identity/,
    );
    expect(createCorporateSubAccount).not.toHaveBeenCalled();
    const m = await merchants.findById(id).lean();
    expect(m?.account_provision_error).toMatch(/no verified identity/);
  });

  describe('status for the admin organisation page', () => {
    it("shows SafeHaven's answer from before retries existed, and that a retry is due now", async () => {
      // Failed at sign-up on the old code: no attempt fields at all.
      const id = await waitingOrganisation({
        account_provision_attempts: undefined,
        account_provision_attempted_at: undefined,
        account_provision_error: undefined,
      });
      await auditLogs.collection.insertOne({
        user_id: await ownerOf(id),
        operation_type: SafeHavenOperationType.SUBACCOUNT_CREATE,
        environment: 'production',
        outcome: 'failed',
        error_message: 'Phone number already exists',
        request_payload: { identityNumber: '22222222222' },
        created_at: new Date(Date.now() - 3 * 24 * 60 * MINUTE),
      });

      const now = new Date();
      const status = await service.getCollectionAccountStatus(id, now);
      expect(status).toMatchObject({
        state: 'retrying',
        account_number: null,
        attempts: 0,
        last_error: 'Phone number already exists',
        next_retry_at: now,
      });
      expect(status.history).toEqual([
        expect.objectContaining({
          outcome: 'failed',
          error: 'Phone number already exists',
        }),
      ]);
      // The request payload (identity numbers) never reaches the page.
      expect(JSON.stringify(status)).not.toContain('22222222222');
    });

    it('lists each retry with its answer, newest first, and when the next one is', async () => {
      const id = await waitingOrganisation({
        account_provision_attempted_at: null,
      });
      createCorporateSubAccount.mockRejectedValue(
        new Error('Company registration number is invalid'),
      );
      const at = new Date();
      await expect(service.provisionCollectionAccount(id, at)).rejects.toThrow();
      await auditRows(await ownerOf(id), 1);

      const status = await service.getCollectionAccountStatus(id, at);
      expect(status.state).toBe('retrying');
      expect(status.attempts).toBe(2);
      expect(status.last_error).toBe('Company registration number is invalid');
      expect(status.next_retry_at).toEqual(
        new Date(at.getTime() + retryDelayMs(2)),
      );
      expect(status.history[0]).toMatchObject({
        outcome: 'failed',
        error: 'Company registration number is invalid',
      });
    });

    it('needs attention once the automatic tries are used up', async () => {
      const id = await waitingOrganisation({
        account_provision_attempts: MAX_AUTO_PROVISION_ATTEMPTS,
      });
      const status = await service.getCollectionAccountStatus(id);
      expect(status.state).toBe('needs_attention');
      expect(status.next_retry_at).toBeNull();
    });

    it('is ready once the account exists', async () => {
      const id = await waitingOrganisation({
        account_number: '0123456789',
        account_provision_error: null,
      });
      const status = await service.getCollectionAccountStatus(id);
      expect(status).toMatchObject({
        state: 'ready',
        account_number: '0123456789',
        last_error: null,
        next_retry_at: null,
      });
    });
  });

  describe('SafeHaven created the account but sent no number', () => {
    it('keeps the id, then reads the account by id instead of creating another', async () => {
      const id = await waitingOrganisation({
        account_provision_attempted_at: null,
      });
      createCorporateSubAccount.mockResolvedValue({
        _id: 'sh-pending-1',
        providerMessage: 'Account creation in progress',
      });

      await expect(service.provisionCollectionAccount(id)).rejects.toThrow(
        /sh-pending-1.*Account creation in progress/,
      );
      let m = await merchants.findById(id).lean();
      expect(m?.safehaven_id).toBe('sh-pending-1');
      expect(m?.account_number).toBeNull();

      // Still no number at SafeHaven: nothing new is created.
      getAccount.mockResolvedValue({ _id: 'sh-pending-1', status: 'PENDING' });
      const later = new Date(Date.now() + 2 * MINUTE);
      await expect(
        service.provisionCollectionAccount(id, later),
      ).rejects.toThrow(/account status PENDING/);

      // Now it has one.
      getAccount.mockResolvedValue({
        _id: 'sh-pending-1',
        accountNumber: '0123456789',
        accountName: 'Grace Chapel',
      });
      await expect(
        service.provisionCollectionAccount(
          id,
          new Date(later.getTime() + 2 * MINUTE),
        ),
      ).resolves.toEqual({
        account_number: '0123456789',
        account_name: 'Grace Chapel',
      });
      expect(createCorporateSubAccount).toHaveBeenCalledTimes(1);
      expect(getAccount).toHaveBeenCalledWith('sh-pending-1');
      m = await merchants.findById(id).lean();
      expect(m?.account_number).toBe('0123456789');
      expect(m?.account_provision_error).toBeNull();
    });

    it('finds the id in earlier replies for organisations from before, and never creates again', async () => {
      const id = await waitingOrganisation({
        account_provision_attempted_at: null,
      });
      const owner = await ownerOf(id);
      for (const [shId, daysAgo] of [
        ['sh-first', 4],
        ['sh-second', 1],
      ] as const) {
        await auditLogs.collection.insertOne({
          user_id: owner,
          operation_type: SafeHavenOperationType.SUBACCOUNT_CREATE,
          environment: 'production',
          outcome: 'success',
          error_message: null,
          raw_response: { _id: shId, bvn: '22222222222' },
          created_at: new Date(Date.now() - daysAgo * 24 * 60 * MINUTE),
        });
      }
      getAccount.mockResolvedValue({
        _id: 'sh-first',
        accountNumber: '0123456789',
        accountName: 'Grace Chapel',
      });

      const status = await service.getCollectionAccountStatus(id);
      expect(status.safehaven_account_ids.sort()).toEqual([
        'sh-first',
        'sh-second',
      ]);
      expect(JSON.stringify(status)).not.toContain('22222222222');
      expect(status.history[0].reply).toMatchObject({ bvn: '[hidden]' });

      await service.provisionCollectionAccount(id);
      // The first account SafeHaven made is the one kept.
      expect(getAccount).toHaveBeenCalledWith('sh-first');
      expect(createCorporateSubAccount).not.toHaveBeenCalled();
      const m = await merchants.findById(id).lean();
      expect(m?.safehaven_id).toBe('sh-first');
      expect(m?.account_number).toBe('0123456789');
    });
  });

  it("stops automatic retries when SafeHaven refuses, and keeps its reply", async () => {
    const id = await waitingOrganisation({
      account_provision_attempted_at: null,
    });
    const reply = { statusCode: 200, message: 'No director match provided details' };
    createCorporateSubAccount.mockRejectedValue(
      new SafeHavenRefusedError(reply.message, reply),
    );

    await expect(service.provisionCollectionAccount(id)).rejects.toThrow(
      /refused to open the account: "No director match provided details"/,
    );
    const m = await merchants.findById(id).lean();
    expect(m?.account_provision_attempts).toBe(MAX_AUTO_PROVISION_ATTEMPTS);

    const later = new Date(Date.now() + 24 * 60 * MINUTE);
    expect(await service.retryMissingCollectionAccounts(later)).toBe(0);
    expect(createCorporateSubAccount).toHaveBeenCalledTimes(1);

    await auditRows(await ownerOf(id), 1);
    const status = await service.getCollectionAccountStatus(id);
    expect(status.state).toBe('needs_attention');
    expect(status.history[0]).toMatchObject({
      outcome: 'failed',
      reply: { message: 'No director match provided details' },
    });
  });

  it('shows older HTTP-200 refusals as refused, and an admin can still ask again', async () => {
    const id = await waitingOrganisation({
      account_provision_attempted_at: null,
    });
    await auditLogs.collection.insertOne({
      user_id: await ownerOf(id),
      operation_type: SafeHavenOperationType.SUBACCOUNT_CREATE,
      environment: 'production',
      outcome: 'success',
      error_message: null,
      raw_response: { statusCode: 200, message: 'No director match provided details' },
      created_at: new Date(Date.now() - 2 * 24 * 60 * MINUTE),
    });

    const status = await service.getCollectionAccountStatus(id);
    expect(status.history[0]).toMatchObject({
      outcome: 'refused',
      error: 'No director match provided details',
    });

    createCorporateSubAccount.mockResolvedValue(opened);
    await expect(service.provisionCollectionAccount(id)).resolves.toEqual({
      account_number: '0123456789',
      account_name: 'Grace Chapel',
    });
  });

  describe('correcting the CAC number', () => {
    it('saves the change with the reason and lets the job ask SafeHaven again', async () => {
      const id = await waitingOrganisation({
        account_provision_attempts: MAX_AUTO_PROVISION_ATTEMPTS,
        account_provision_error: 'No director match provided details',
      });

      await expect(
        finder.correctRegistrationNumber(id, 'rc654321', 'Typo: certificate says RC654321', 'admin-1'),
      ).resolves.toEqual({ registration_number: 'RC654321' });

      const m = await merchants.findById(id).lean();
      expect(m?.registration_number).toBe('RC654321');
      expect(m?.account_provision_attempts).toBe(0);
      expect(m?.account_provision_error).toBeNull();
      expect(m?.registration_number_changes).toEqual([
        expect.objectContaining({
          from: 'RC123456',
          to: 'RC654321',
          reason: 'Typo: certificate says RC654321',
          admin_id: 'admin-1',
        }),
      ]);

      createCorporateSubAccount.mockResolvedValue(opened);
      expect(await service.retryMissingCollectionAccounts()).toBe(1);
      expect(createCorporateSubAccount).toHaveBeenCalledWith(
        expect.objectContaining({ companyRegistrationNumber: 'RC654321' }),
      );
    });

    it("won't take another organisation's number, or change it once the account exists", async () => {
      const id = await waitingOrganisation();
      await waitingOrganisation({
        registration_number: 'RC777777',
        email: 'office@hopechurch.org',
      });
      await expect(
        finder.correctRegistrationNumber(id, 'RC777777', 'Wrong number', 'admin-1'),
      ).rejects.toThrow(/Another organisation/);

      const withAccount = await waitingOrganisation({
        account_number: '0999999999',
        registration_number: 'RC888888',
        email: 'office@faithhall.org',
      });
      await expect(
        finder.correctRegistrationNumber(withAccount, 'RC888889', 'Wrong number', 'admin-1'),
      ).rejects.toThrow(/already has its account/);
    });
  });

  describe('finding and linking an account SafeHaven made', () => {
    it('finds unused sub-accounts made since sign-up, name matches first', async () => {
      const id = await waitingOrganisation({
        created_at: new Date(Date.now() - 5 * 24 * 60 * MINUTE),
      });
      await customerAccounts.collection.insertOne({
        account_number: '0111111111',
        user_id: 'someone',
      });
      const recent = new Date(Date.now() - 4 * 24 * 60 * MINUTE).toISOString();
      listAccounts
        .mockResolvedValueOnce({
          accounts: [
            { _id: 'sh-other', accountNumber: '0222222222', accountName: 'Ade Bello', createdAt: recent },
            { _id: 'sh-grace', accountNumber: '0333333333', accountName: 'GRACE CHAPEL / GRACE CHAPEL', createdAt: recent, bvn: '22222222222' },
            { _id: 'sh-customer', accountNumber: '0111111111', accountName: 'Grace Chapel', createdAt: recent },
            { _id: 'sh-old', accountNumber: '0444444444', accountName: 'Grace Chapel', createdAt: '2024-01-01T00:00:00.000Z' },
            ...Array.from({ length: 96 }, (_, i) => ({
              _id: `sh-filler-${i}`,
              accountNumber: '',
              accountName: 'x',
              createdAt: recent,
            })),
          ],
          total: 101,
          pages: 2,
        })
        .mockResolvedValueOnce({
          accounts: [
            { _id: 'sh-gone', accountNumber: '0555555555', accountName: 'Grace Chapel', createdAt: recent, isDeleted: true },
          ],
          total: 101,
          pages: 2,
        });

      const result = await finder.findCandidates(id);
      expect(listAccounts).toHaveBeenCalledTimes(2);
      expect(result.complete).toBe(true);
      expect(result.candidates.map((c) => c.safehaven_id)).toEqual([
        'sh-grace',
        'sh-other',
      ]);
      expect(result.candidates[0].name_matches).toBe(true);
      expect(JSON.stringify(result)).not.toContain('22222222222');
    });

    it('links an unused sub-account after reading it again from SafeHaven', async () => {
      const id = await waitingOrganisation();
      getAccount.mockResolvedValue({
        _id: 'sh-grace',
        accountNumber: '0333333333',
        accountName: 'GRACE CHAPEL',
        isSubAccount: true,
      });

      await expect(finder.link(id, 'sh-grace', 'admin-1')).resolves.toEqual({
        account_number: '0333333333',
        account_name: 'GRACE CHAPEL',
      });
      const m = await merchants.findById(id).lean();
      expect(m?.account_number).toBe('0333333333');
      expect(m?.safehaven_id).toBe('sh-grace');
      expect(createCorporateSubAccount).not.toHaveBeenCalled();

      // Already linked: refused.
      await expect(finder.link(id, 'sh-grace', 'admin-1')).rejects.toThrow(
        /already has account/,
      );
    });

    it("won't link an account a customer already uses", async () => {
      const id = await waitingOrganisation();
      await customerAccounts.collection.insertOne({
        account_number: '0111111111',
        user_id: 'someone',
      });
      getAccount.mockResolvedValue({
        _id: 'sh-customer',
        accountNumber: '0111111111',
        accountName: 'Grace Chapel',
      });
      await expect(finder.link(id, 'sh-customer', 'admin-1')).rejects.toThrow(
        /already belongs to someone else/,
      );
      const m = await merchants.findById(id).lean();
      expect(m?.account_number).toBeNull();
    });
  });
});

