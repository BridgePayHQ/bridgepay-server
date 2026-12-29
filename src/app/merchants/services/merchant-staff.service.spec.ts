import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { MailService } from '../../modules/mail/mail.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import { MerchantRole, MerchantUser } from '../schemas/merchant-user.schema';
import { MerchantDeviceCredential } from '../schemas/merchant-device-credential.schema';
import { MerchantStaffService } from './merchant-staff.service';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';

const merchantId = new Types.ObjectId();
const ownerId = new Types.ObjectId();

const merchant = { _id: merchantId, name: 'Grace Chapel' };
const person = (overrides: Record<string, unknown> = {}) => ({
  _id: new Types.ObjectId(),
  merchant_id: merchantId.toString(),
  email: 'ada@gracechapel.org',
  firstname: 'Ada',
  lastname: 'Obi',
  role: MerchantRole.TREASURER,
  is_deactivated: false,
  invited_at: null,
  invite_accepted_at: null,
  ...overrides,
});
const owner = person({
  _id: ownerId,
  email: 'owner@gracechapel.org',
  firstname: 'Tunde',
  role: MerchantRole.OWNER,
});

describe('MerchantStaffService', () => {
  const deviceCredentials = { updateMany: jest.fn() };
  type Fields = Record<string, unknown>;
  type Update = { $set: Fields; $unset?: Fields };
  const model = {
    findOne: jest.fn(),
    create: jest.fn<Promise<unknown>, [Fields]>(),
    findByIdAndUpdate: jest.fn<Promise<unknown>, [unknown, Update, unknown]>(),
    updateOne: jest.fn(),
  };
  const merchantsService = { getContext: jest.fn() };
  const mail = {
    sendMail: jest.fn<
      Promise<void>,
      [{ to: string; subject: string; text: string; html?: string }]
    >(),
  };
  const refreshTokens = { revokeAllForUser: jest.fn() };
  const sessions = { revokeAllSessionsForUser: jest.fn() };
  const notifications = {
    notify: jest.fn<
      void,
      [{ staffId?: string; title: string; message: string }]
    >(),
  };
  const config: Record<string, string> = { NODE_ENV: 'production' };
  let service: MerchantStaffService;

  const signedInAs = (staff: ReturnType<typeof person>) =>
    merchantsService.getContext.mockResolvedValue({ staff, merchant });

  beforeEach(async () => {
    jest.clearAllMocks();
    model.updateOne.mockResolvedValue({ modifiedCount: 1 });
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantStaffService,
        { provide: getModelToken(MerchantUser.name), useValue: model },
        {
          provide: getModelToken(MerchantDeviceCredential.name),
          useValue: deviceCredentials,
        },
        { provide: MerchantsService, useValue: merchantsService },
        {
          provide: ConfigService,
          useValue: { get: (k: string, d?: string) => config[k] ?? d },
        },
        { provide: MailService, useValue: mail },
        { provide: RefreshTokenService, useValue: refreshTokens },
        { provide: SessionService, useValue: sessions },
        { provide: MerchantNotificationsService, useValue: notifications },
      ],
    }).compile();
    service = moduleRef.get(MerchantStaffService);
    signedInAs(owner);
  });

  const DTO = {
    first_name: 'Ada',
    last_name: 'Obi',
    email: 'Ada@GraceChapel.org ',
    role: MerchantRole.TREASURER,
  } as const;

  describe('invite', () => {
    it('creates an invited member and emails a set-password link', async () => {
      model.findOne.mockResolvedValue(null);
      model.create.mockImplementation((fields: Record<string, unknown>) =>
        Promise.resolve({ _id: new Types.ObjectId(), ...fields }),
      );

      const view = await service.invite(ownerId.toString(), DTO);

      expect(view).toMatchObject({
        name: 'Ada Obi',
        email: 'ada@gracechapel.org',
        role: 'treasurer',
        status: 'invited',
        is_me: false,
      });
      const fields = model.create.mock.calls[0][0];
      expect(fields).toMatchObject({
        merchant_id: merchantId.toString(),
        invited_by: ownerId.toString(),
        invite_accepted_at: null,
      });
      // The placeholder password is a hash nobody knows.
      expect(String(fields.password)).toMatch(/^\$2[aby]\$/);
      const mailArgs = mail.sendMail.mock.calls[0][0];
      expect(mailArgs.to).toBe('ada@gracechapel.org');
      expect(mailArgs.subject).toContain('Grace Chapel');
      expect(mailArgs.text).toMatch(
        // An https page email apps can open, not the app's own link.
        /https:\/\/\S+\/public\/reset-password\.html\?token=[0-9a-f]{64}&invite=1/,
      );
      expect(mailArgs.text).toContain('a Treasurer');
      // The link survives strict mail apps: "&" escaped in the HTML, and
      // the address written out under the button as well.
      expect(mailArgs.html).toMatch(
        /href="https:\/\/\S+\/public\/reset-password\.html\?token=[0-9a-f]{64}&amp;invite=1"/,
      );
      expect(mailArgs.html).not.toMatch(/&invite=1/);
      expect(mailArgs.html).toContain('If the button doesn');
    });

    it('only lets the owner invite', async () => {
      signedInAs(person({ role: MerchantRole.ADMIN }));
      await expect(service.invite('x', DTO)).rejects.toBeInstanceOf(
        CustomException,
      );
      expect(model.create).not.toHaveBeenCalled();
    });

    it('refuses an email used by another organisation or already on the team', async () => {
      model.findOne.mockResolvedValueOnce(
        person({ merchant_id: new Types.ObjectId().toString() }),
      );
      await expect(service.invite(ownerId.toString(), DTO)).rejects.toThrow(
        /another BridgePay organisation/,
      );
      model.findOne.mockResolvedValueOnce(person());
      await expect(service.invite(ownerId.toString(), DTO)).rejects.toThrow(
        /already on your team/,
      );
      model.findOne.mockResolvedValueOnce(person({ invited_at: new Date() }));
      await expect(service.invite(ownerId.toString(), DTO)).rejects.toThrow(
        /already been invited/,
      );
    });

    it('brings back someone removed earlier as a fresh invitation', async () => {
      const removed = person({ is_deactivated: true });
      model.findOne.mockResolvedValue(removed);
      model.findByIdAndUpdate.mockImplementation(
        (_id: unknown, update: { $set: Record<string, unknown> }) =>
          Promise.resolve({ ...removed, ...update.$set }),
      );

      const view = await service.invite(ownerId.toString(), DTO);

      expect(view.status).toBe('invited');
      expect(model.create).not.toHaveBeenCalled();
      const update = model.findByIdAndUpdate.mock.calls[0][1] as {
        $set: Record<string, unknown>;
        $unset: Record<string, unknown>;
      };
      expect(update.$set.is_deactivated).toBe(false);
      expect(update.$unset).toHaveProperty('transaction_pin');
    });
  });

  describe('changeRole', () => {
    it("changes a member's role and tells them", async () => {
      const member = person();
      model.findOne.mockResolvedValue(member);
      model.findByIdAndUpdate.mockResolvedValue({
        ...member,
        role: MerchantRole.ADMIN,
      });

      const view = await service.changeRole(
        ownerId.toString(),
        member._id.toString(),
        { role: MerchantRole.ADMIN },
      );

      expect(view.role).toBe('admin');
      const [notice] = notifications.notify.mock.calls[0];
      expect(notice.staffId).toBe(member._id.toString());
      expect(notice.title).toBe('Your role changed');
      expect(notice.message).toContain('an Admin at Grace Chapel');
    });

    it('never changes your own role or an owner', async () => {
      model.findOne.mockResolvedValueOnce(owner);
      await expect(
        service.changeRole(ownerId.toString(), ownerId.toString(), {
          role: MerchantRole.ADMIN,
        }),
      ).rejects.toThrow(/your own role/);

      const otherOwner = person({ role: MerchantRole.OWNER });
      model.findOne.mockResolvedValueOnce(otherOwner);
      await expect(
        service.changeRole(ownerId.toString(), otherOwner._id.toString(), {
          role: MerchantRole.ADMIN,
        }),
      ).rejects.toThrow(/Super Admin’s role/);
      expect(model.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('is a 404 for someone outside the organisation', async () => {
      model.findOne.mockResolvedValue(null);
      await expect(
        service.changeRole(
          ownerId.toString(),
          new Types.ObjectId().toString(),
          {
            role: MerchantRole.ADMIN,
          },
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      await expect(
        service.changeRole(ownerId.toString(), 'not-an-id', {
          role: MerchantRole.ADMIN,
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('remove', () => {
    it('deactivates the member and signs them out everywhere', async () => {
      const member = person();
      model.findOne.mockResolvedValue(member);

      await expect(
        service.remove(ownerId.toString(), member._id.toString()),
      ).resolves.toEqual({ removed: true });

      expect(model.updateOne).toHaveBeenCalledWith(
        { _id: member._id },
        expect.objectContaining({ $set: { is_deactivated: true } }),
      );
      expect(refreshTokens.revokeAllForUser).toHaveBeenCalledWith(
        member._id.toString(),
      );
      expect(sessions.revokeAllSessionsForUser).toHaveBeenCalledWith(
        member._id.toString(),
      );
      expect(deviceCredentials.updateMany).toHaveBeenCalledWith(
        { staff_id: member._id.toString(), revoked_at: null },
        {
          $set: expect.objectContaining({
            revoke_reason: 'removed from the team',
          }) as object,
        },
      );
    });

    it('never removes yourself', async () => {
      model.findOne.mockResolvedValue(owner);
      await expect(
        service.remove(ownerId.toString(), ownerId.toString()),
      ).rejects.toThrow(/remove yourself/);
      expect(model.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('resendInvite', () => {
    it('sends a fresh link to someone still invited', async () => {
      const invited = person({ invited_at: new Date() });
      model.findOne.mockResolvedValue(invited);

      const view = await service.resendInvite(
        ownerId.toString(),
        invited._id.toString(),
      );

      expect(view.status).toBe('invited');
      expect(mail.sendMail).toHaveBeenCalledTimes(1);
    });

    it('has nothing to resend once they have joined', async () => {
      model.findOne.mockResolvedValue(
        person({ invited_at: new Date(), invite_accepted_at: new Date() }),
      );
      await expect(
        service.resendInvite(
          ownerId.toString(),
          new Types.ObjectId().toString(),
        ),
      ).rejects.toThrow(/already joined/);
      expect(mail.sendMail).not.toHaveBeenCalled();
    });
  });
});
