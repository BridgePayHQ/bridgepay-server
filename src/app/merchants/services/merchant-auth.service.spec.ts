import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Types } from 'mongoose';
import { AuthException } from '@common/exceptions/auth.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { MailService } from '../../modules/mail/mail.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import { MerchantAuthService } from './merchant-auth.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { Merchant, MerchantStatus } from '../schemas/merchant.schema';
import { MerchantUser } from '../schemas/merchant-user.schema';
import { MerchantDeviceCredential } from '../schemas/merchant-device-credential.schema';

const merchantId = new Types.ObjectId();
const staffId = new Types.ObjectId();
const PASSWORD = 'Secret123';
let passwordHash: string;

function staffDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: staffId,
    merchant_id: merchantId.toString(),
    email: 'ada@gracechapel.org',
    firstname: 'Ada',
    lastname: 'Okoro',
    role: 'owner',
    password: passwordHash,
    status: UserStatus.ACTIVE,
    is_deactivated: false,
    ip_addresses: ['1.1.1.1'],
    ...overrides,
  };
}

/** `findOne(...).select(...)` resolves to the doc. */
const selectable = (doc: unknown) => ({
  select: jest.fn().mockResolvedValue(doc),
});

describe('MerchantAuthService', () => {
  const merchantUserModel = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const merchantModel = { findById: jest.fn() };
  const jwtService = { sign: jest.fn(() => 'access.jwt') };
  const configService = {
    get: jest.fn((key: string, fallback?: string) =>
      key === 'NODE_ENV' ? 'test' : fallback,
    ),
  };
  const sessionService = {
    createSession: jest.fn().mockResolvedValue('sid_1'),
    revokeAllSessionsForUser: jest.fn().mockResolvedValue(undefined),
  };
  const refreshTokenService = {
    revokeAllForSession: jest.fn().mockResolvedValue(undefined),
    createRefreshToken: jest.fn().mockResolvedValue('refresh_1'),
    rotateRefreshToken: jest.fn(),
    revokeRefreshToken: jest.fn().mockResolvedValue(undefined),
    revokeAllForUser: jest.fn().mockResolvedValue(undefined),
  };
  const mailService = {
    sendMail: jest
      .fn<Promise<void>, [options: { text: string }]>()
      .mockResolvedValue(undefined),
  };
  const notifications = { notify: jest.fn() };
  const deviceCredentials = {
    find: jest.fn(),
    findOne: jest.fn(),
    create: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
  };
  let service: MerchantAuthService;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(PASSWORD, 4);
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    merchantModel.findById.mockResolvedValue({
      _id: merchantId,
      name: 'Grace Chapel Lagos',
      status: MerchantStatus.ACTIVE,
    });

    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantAuthService,
        {
          provide: getModelToken(MerchantUser.name),
          useValue: merchantUserModel,
        },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
        { provide: SessionService, useValue: sessionService },
        { provide: RefreshTokenService, useValue: refreshTokenService },
        { provide: MailService, useValue: mailService },
        { provide: MerchantNotificationsService, useValue: notifications },
        {
          provide: getModelToken(MerchantDeviceCredential.name),
          useValue: deviceCredentials,
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantAuthService);
  });

  describe('login', () => {
    it('signs a merchant-role token and rotates the refresh token', async () => {
      merchantUserModel.findOne.mockReturnValue(selectable(staffDoc()));

      const result = await service.login(
        'Ada@GraceChapel.org',
        PASSWORD,
        '1.1.1.1',
        'ios',
      );

      expect(merchantUserModel.findOne).toHaveBeenCalledWith({
        email: 'ada@gracechapel.org',
      });
      expect(jwtService.sign).toHaveBeenCalledWith(
        expect.objectContaining({
          sub: staffId.toString(),
          roles: ['MERCHANT'],
          sid: 'sid_1',
        }),
      );
      expect(refreshTokenService.revokeAllForSession).toHaveBeenCalledWith(
        'sid_1',
      );
      expect(result).toMatchObject({
        accessToken: 'access.jwt',
        refreshToken: 'refresh_1',
        user: { firstname: 'Ada', role: 'owner' },
        merchant: { name: 'Grace Chapel Lagos', status: MerchantStatus.ACTIVE },
      });
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('uses one message for a wrong password and an unknown email', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(selectable(staffDoc()));
      const wrongPassword = service.login('ada@gracechapel.org', 'nope');
      await expect(wrongPassword).rejects.toMatchObject({
        message: 'Incorrect email or password.',
      });

      merchantUserModel.findOne.mockReturnValueOnce(selectable(null));
      const unknownEmail = service.login('nobody@gracechapel.org', PASSWORD);
      await expect(unknownEmail).rejects.toMatchObject({
        message: 'Incorrect email or password.',
      });
      expect(sessionService.createSession).not.toHaveBeenCalled();
    });

    it('locks the account after the fifth wrong password and tells the staff member', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(staffDoc({ failed_login_attempts: 4 })),
      );

      await expect(
        service.login('ada@gracechapel.org', 'nope', '9.9.9.9'),
      ).rejects.toMatchObject({
        errorCode: ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      });

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { failed_login_attempts: number; login_locked_until: Date } },
      ];
      expect(update.$set.failed_login_attempts).toBe(0);
      expect(update.$set.login_locked_until.getTime()).toBeGreaterThan(
        Date.now() + 14 * 60_000,
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Sign-in locked',
          staffId: staffId.toString(),
        }),
      );
      expect(sessionService.createSession).not.toHaveBeenCalled();
    });

    it('refuses a locked account even with the right password, and unlocks it after success', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({ login_locked_until: new Date(Date.now() + 5 * 60_000) }),
        ),
      );
      await expect(
        service.login('ada@gracechapel.org', PASSWORD),
      ).rejects.toMatchObject({
        errorCode: ErrorCodes.OTP_ATTEMPTS_EXCEEDED,
      });
      expect(sessionService.createSession).not.toHaveBeenCalled();

      // Lock has expired: the correct password signs in and clears the counters.
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({
            failed_login_attempts: 3,
            login_locked_until: new Date(Date.now() - 1000),
          }),
        ),
      );
      await service.login('ada@gracechapel.org', PASSWORD, '1.1.1.1');
      const calls = merchantUserModel.updateOne.mock.calls as [
        unknown,
        {
          $set: { failed_login_attempts?: number };
          $unset?: Record<string, number>;
        },
      ][];
      const [, lastUpdate] = calls[calls.length - 1];
      expect(lastUpdate.$set.failed_login_attempts).toBe(0);
      expect(lastUpdate.$unset).toEqual({ login_locked_until: 1 });
    });

    it('refuses deactivated staff and suspended organisations', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(staffDoc({ is_deactivated: true })),
      );
      await expect(
        service.login('ada@gracechapel.org', PASSWORD),
      ).rejects.toBeInstanceOf(AuthException);

      merchantUserModel.findOne.mockReturnValueOnce(selectable(staffDoc()));
      merchantModel.findById.mockResolvedValueOnce({
        _id: merchantId,
        name: 'Grace Chapel Lagos',
        status: MerchantStatus.SUSPENDED,
      });
      await expect(
        service.login('ada@gracechapel.org', PASSWORD),
      ).rejects.toMatchObject({ errorCode: ErrorCodes.ACCOUNT_DISABLED });
    });

    it('records a new IP and warns the staff member about it', async () => {
      merchantUserModel.findOne.mockReturnValue(selectable(staffDoc()));

      await service.login('ada@gracechapel.org', PASSWORD, '9.9.9.9', 'ios');

      expect(merchantUserModel.updateOne).toHaveBeenCalledWith(
        { _id: staffId },
        expect.objectContaining({ $addToSet: { ip_addresses: '9.9.9.9' } }),
      );
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          staffId: staffId.toString(),
          title: 'New device sign-in',
        }),
      );
    });
  });

  describe('refreshToken', () => {
    it('issues a new access token for the rotated session', async () => {
      refreshTokenService.rotateRefreshToken.mockResolvedValue({
        newRawToken: 'refresh_2',
        userId: staffId.toString(),
        sessionId: 'sid_1',
      });
      merchantUserModel.findById.mockResolvedValue(staffDoc());

      await expect(service.refreshToken('refresh_1')).resolves.toEqual({
        accessToken: 'access.jwt',
        newRefreshToken: 'refresh_2',
      });
    });

    it('rejects a rotated token whose staff account has since been suspended', async () => {
      refreshTokenService.rotateRefreshToken.mockResolvedValue({
        newRawToken: 'refresh_2',
        userId: staffId.toString(),
        sessionId: 'sid_1',
      });
      merchantUserModel.findById.mockResolvedValue(
        staffDoc({ status: UserStatus.SUSPENDED }),
      );
      await expect(service.refreshToken('refresh_1')).rejects.toBeInstanceOf(
        AuthException,
      );

      merchantUserModel.findById.mockResolvedValue(null);
      await expect(service.refreshToken('refresh_1')).rejects.toMatchObject({
        errorCode: ErrorCodes.RESOURCE_NOT_FOUND,
      });
    });
  });

  describe('password reset', () => {
    it('stays silent for an unknown email', async () => {
      merchantUserModel.findOne.mockResolvedValue(null);
      await expect(
        service.initiatePasswordReset('nobody@gracechapel.org'),
      ).resolves.toBeUndefined();
      expect(merchantUserModel.updateOne).not.toHaveBeenCalled();
      expect(mailService.sendMail).not.toHaveBeenCalled();
    });

    it('stores only a hash of the link token, with a 30-minute expiry, and emails the link', async () => {
      merchantUserModel.findOne.mockResolvedValue(staffDoc());
      const before = Date.now();

      await service.initiatePasswordReset('ada@gracechapel.org');

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        {
          $set: {
            password_reset_token_hash: string;
            password_reset_expires_at: Date;
          };
        },
      ];
      const {
        password_reset_token_hash: hash,
        password_reset_expires_at: expiry,
      } = update.$set;
      expect(hash).toMatch(/^[a-f0-9]{64}$/);
      expect(expiry.getTime() - before).toBeGreaterThanOrEqual(
        30 * 60_000 - 1000,
      );
      expect(expiry.getTime() - before).toBeLessThanOrEqual(30 * 60_000 + 1000);

      const [mail] = mailService.sendMail.mock.calls[0];
      const token = /token=([a-f0-9]{64})/.exec(mail.text)?.[1];
      expect(token).toBeDefined();
      expect(createHash('sha256').update(token!).digest('hex')).toBe(hash);
    });

    it('rejects an expired or unknown link', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({ password_reset_expires_at: new Date(Date.now() - 1000) }),
        ),
      );
      await expect(
        service.resetPassword('tok', 'NewSecret1'),
      ).rejects.toMatchObject({
        errorCode: ErrorCodes.TOKEN_EXPIRED,
      });

      merchantUserModel.findOne.mockReturnValueOnce(selectable(null));
      await expect(
        service.resetPassword('tok', 'NewSecret1'),
      ).rejects.toBeInstanceOf(AuthException);
      expect(merchantUserModel.updateOne).not.toHaveBeenCalled();
    });

    it('accepts an invitation: the first password marks them joined and tells the team', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({
            password_reset_expires_at: new Date(Date.now() + 60_000),
            invited_at: new Date(Date.now() - 60_000),
            invite_accepted_at: null,
          }),
        ),
      );

      await service.resetPassword('tok', 'NewSecret1');

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { invite_accepted_at?: Date } },
      ];
      expect(update.$set.invite_accepted_at).toBeInstanceOf(Date);
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'New team member' }),
      );
    });

    it('an ordinary reset does not touch the invitation or tell the team', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({
            password_reset_expires_at: new Date(Date.now() + 60_000),
          }),
        ),
      );

      await service.resetPassword('tok', 'NewSecret1');

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(update.$set).not.toHaveProperty('invite_accepted_at');
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('sets the new password, burns the token and signs every device out', async () => {
      merchantUserModel.findOne.mockReturnValueOnce(
        selectable(
          staffDoc({
            password_reset_expires_at: new Date(Date.now() + 60_000),
          }),
        ),
      );

      await service.resetPassword('tok', 'NewSecret1');

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { password: string }; $unset: Record<string, number> },
      ];
      expect(await bcrypt.compare('NewSecret1', update.$set.password)).toBe(
        true,
      );
      expect(update.$unset).toEqual({
        password_reset_token_hash: 1,
        password_reset_expires_at: 1,
      });
      expect(refreshTokenService.revokeAllForUser).toHaveBeenCalledWith(
        staffId.toString(),
      );
      expect(sessionService.revokeAllSessionsForUser).toHaveBeenCalledWith(
        staffId.toString(),
      );
    });
  });

  describe('biometric sign-in (device credential)', () => {
    const credentialId = new Types.ObjectId().toString();
    const sha = (v: string) => createHash('sha256').update(v).digest('hex');
    const SECRET = 'a'.repeat(64);
    const stored = (overrides: Record<string, unknown> = {}) => ({
      _id: credentialId,
      staff_id: staffId.toString(),
      secret_hash: sha(SECRET),
      ...overrides,
    });
    const findsCredential = (doc: unknown) =>
      deviceCredentials.findOne.mockReturnValue(selectable(doc));

    describe('enable', () => {
      beforeEach(() => {
        merchantUserModel.findById.mockResolvedValue(staffDoc());
        deviceCredentials.find.mockReturnValue({
          sort: () => ({ select: () => ({ lean: () => Promise.resolve([]) }) }),
        });
        deviceCredentials.create.mockImplementation(
          (doc: Record<string, unknown>) =>
            Promise.resolve({ ...doc, _id: credentialId }),
        );
      });

      it('returns a fresh secret once and stores only its hash', async () => {
        const result = await service.enableDeviceCredential(
          staffId.toString(),
          'Pixel 8',
        );

        expect(result.credential_id).toBe(credentialId);
        expect(result.secret).toMatch(/^[a-f0-9]{64}$/);
        const [created] = deviceCredentials.create.mock.calls[0] as [
          Record<string, unknown>,
        ];
        expect(created).toMatchObject({
          staff_id: staffId.toString(),
          merchant_id: merchantId.toString(),
          secret_hash: sha(result.secret),
          device_name: 'Pixel 8',
        });
        expect(JSON.stringify(created)).not.toContain(result.secret);
        expect(notifications.notify).toHaveBeenCalledWith(
          expect.objectContaining({ title: 'Biometric sign-in turned on' }),
        );
      });

      it('drops the oldest phone beyond five', async () => {
        const ids = [1, 2, 3, 4, 5].map((n) => ({ _id: `c${n}` }));
        deviceCredentials.find.mockReturnValue({
          sort: () => ({
            select: () => ({ lean: () => Promise.resolve(ids) }),
          }),
        });

        await service.enableDeviceCredential(staffId.toString());

        expect(deviceCredentials.updateMany).toHaveBeenCalledWith(
          { _id: { $in: ['c1'] } },
          {
            $set: expect.objectContaining({
              revoke_reason: 'replaced by a newer phone',
            }) as object,
          },
        );
      });

      it('refuses a deactivated staff member', async () => {
        merchantUserModel.findById.mockResolvedValue(
          staffDoc({ is_deactivated: true }),
        );
        await expect(
          service.enableDeviceCredential(staffId.toString()),
        ).rejects.toBeInstanceOf(AuthException);
        expect(deviceCredentials.create).not.toHaveBeenCalled();
      });
    });

    describe('sign in', () => {
      beforeEach(() => {
        merchantUserModel.findById.mockResolvedValue(staffDoc());
      });

      it('signs in like a password sign-in and replaces the secret', async () => {
        findsCredential(stored());

        const result = await service.signInWithDeviceCredential(
          credentialId,
          SECRET,
          '1.1.1.1',
          'ios',
        );

        expect(result).toMatchObject({
          accessToken: 'access.jwt',
          refreshToken: 'refresh_1',
          user: { firstname: 'Ada' },
          biometric: { credential_id: credentialId },
        });
        expect(result.biometric.secret).toMatch(/^[a-f0-9]{64}$/);
        expect(result.biometric.secret).not.toBe(SECRET);
        expect(deviceCredentials.updateOne).toHaveBeenCalledWith(
          { _id: credentialId },
          {
            $set: expect.objectContaining({
              secret_hash: sha(result.biometric.secret),
            }) as object,
          },
        );
        expect(sessionService.createSession).toHaveBeenCalled();
      });

      it('switches the credential off on a wrong secret', async () => {
        findsCredential(stored());

        await expect(
          service.signInWithDeviceCredential(credentialId, 'b'.repeat(64)),
        ).rejects.toMatchObject({
          errorCode: ErrorCodes.INVALID_CREDENTIALS,
        });
        expect(deviceCredentials.updateOne).toHaveBeenCalledWith(
          { _id: credentialId },
          {
            $set: expect.objectContaining({
              revoke_reason: 'wrong secret',
            }) as object,
          },
        );
        expect(sessionService.createSession).not.toHaveBeenCalled();
      });

      it('refuses a credential that is switched off or unknown', async () => {
        findsCredential(null);
        await expect(
          service.signInWithDeviceCredential(credentialId, SECRET),
        ).rejects.toBeInstanceOf(AuthException);
        await expect(
          service.signInWithDeviceCredential('not-an-id', SECRET),
        ).rejects.toBeInstanceOf(AuthException);
        expect(sessionService.createSession).not.toHaveBeenCalled();
      });

      it('refuses someone removed from the team', async () => {
        findsCredential(stored());
        merchantUserModel.findById.mockResolvedValue(
          staffDoc({ is_deactivated: true }),
        );
        await expect(
          service.signInWithDeviceCredential(credentialId, SECRET),
        ).rejects.toBeInstanceOf(AuthException);
        expect(sessionService.createSession).not.toHaveBeenCalled();
      });

      it('refuses when the organisation is suspended', async () => {
        findsCredential(stored());
        merchantModel.findById.mockResolvedValue({
          _id: merchantId,
          status: MerchantStatus.SUSPENDED,
        });
        await expect(
          service.signInWithDeviceCredential(credentialId, SECRET),
        ).rejects.toMatchObject({ errorCode: ErrorCodes.ACCOUNT_DISABLED });
      });
    });

    describe('turn off', () => {
      it('needs the phone\'s secret: an id alone changes nothing', async () => {
        findsCredential(stored());
        await service.disableDeviceCredential(credentialId, 'b'.repeat(64));
        expect(deviceCredentials.updateOne).not.toHaveBeenCalled();
      });

      it('switches it off with the right secret', async () => {
        findsCredential(stored());
        await service.disableDeviceCredential(credentialId, SECRET);
        expect(deviceCredentials.updateOne).toHaveBeenCalledWith(
          { _id: credentialId, revoked_at: null },
          {
            $set: expect.objectContaining({
              revoke_reason: 'turned off on the phone',
            }) as object,
          },
        );
      });

      it('does nothing for an unknown or malformed id', async () => {
        findsCredential(null);
        await service.disableDeviceCredential(credentialId, SECRET);
        await service.disableDeviceCredential('not-an-id', SECRET);
        expect(deviceCredentials.updateOne).not.toHaveBeenCalled();
      });
    });

    it('a password reset switches every phone off', async () => {
      await service.revokeDeviceCredentials(
        staffId.toString(),
        'password reset',
      );
      expect(deviceCredentials.updateMany).toHaveBeenCalledWith(
        { staff_id: staffId.toString(), revoked_at: null },
        {
          $set: expect.objectContaining({
            revoke_reason: 'password reset',
          }) as object,
        },
      );
    });
  });
});
