import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { AccountPurgeService } from './account-purge.service';
import { User } from '../schemas/user.schema';
import { Address } from '@common/schemas/address.schema';
import { NextOfKin } from '@common/schemas/next-of-kin.schema';
import { StorageService } from '@common/storage/storage.service';
import { RefreshTokenService } from '../../auth/services/refresh-token.service';
import { SessionService } from '../../security/services/session.service';
import { IdentityDuplicatesService } from '../../identity-duplicates/identity-duplicates.service';

type UserUpdate = {
  $set: Record<string, unknown>;
  $unset: Record<string, unknown>;
};

type PurgeFilter = {
  is_deactivated: boolean;
  purged_at: null;
  deletion_scheduled_for: { $ne: null; $lte: Date };
};

const purgeArgs = {
  address_id: null,
  next_of_kin_id: null,
  profilePicture: null,
} as unknown as Parameters<AccountPurgeService['purgeUser']>[1];

/**
 * Chainable stub for `model.find().select().limit().lean()`.
 */
function findChain(result: unknown[]) {
  const chain = {
    select: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
  return jest.fn().mockReturnValue(chain);
}

describe('AccountPurgeService', () => {
  const userModel = {
    find: findChain([]),
    updateOne: jest.fn(),
  };
  const addressModel = { deleteOne: jest.fn() };
  const nokModel = {
    findById: jest.fn(),
    deleteOne: jest.fn(),
    deleteMany: jest.fn(),
  };
  const storageService = { deleteFile: jest.fn() };
  const refreshTokenService = { revokeAllForUser: jest.fn() };
  const sessionService = { revokeAllSessionsForUser: jest.fn() };

  let service: AccountPurgeService;

  beforeEach(async () => {
    jest.clearAllMocks();
    userModel.updateOne.mockResolvedValue({ matchedCount: 1 });
    addressModel.deleteOne.mockResolvedValue({ deletedCount: 1 });
    nokModel.deleteOne.mockResolvedValue({ deletedCount: 1 });
    nokModel.deleteMany.mockResolvedValue({ deletedCount: 0 });
    nokModel.findById.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      lean: jest.fn().mockResolvedValue(null),
    });
    storageService.deleteFile.mockResolvedValue(undefined);
    refreshTokenService.revokeAllForUser.mockResolvedValue(undefined);
    sessionService.revokeAllSessionsForUser.mockResolvedValue(undefined);

    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: IdentityDuplicatesService, useValue: { assertIdentityNumberFree: jest.fn(), assertPhoneFree: jest.fn(), remember: jest.fn(), forget: jest.fn() } },
        AccountPurgeService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Address.name), useValue: addressModel },
        { provide: getModelToken(NextOfKin.name), useValue: nokModel },
        { provide: StorageService, useValue: storageService },
        { provide: RefreshTokenService, useValue: refreshTokenService },
        { provide: SessionService, useValue: sessionService },
      ],
    }).compile();

    service = moduleRef.get(AccountPurgeService);
  });

  describe('purgeUser', () => {
    it('anonymises PII, scrambles the password, releases unique handles and stamps purged_at', async () => {
      const ok = await service.purgeUser('u1', purgeArgs);

      expect(ok).toBe(true);
      expect(userModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update] = userModel.updateOne.mock.calls[0] as [
        Record<string, unknown>,
        UserUpdate,
      ];

      // Guarded so a second run is a no-op.
      expect(filter).toEqual({ _id: 'u1', purged_at: null });

      expect(update.$set.email).toBe('deleted+u1@deleted.bridgepay.invalid');
      expect(update.$set.firstname).toBe('Deleted');
      expect(update.$set.lastname).toBe('User');
      expect(update.$set.phone).toBeNull();
      expect(update.$set.dob).toBeNull();
      expect(update.$set.transaction_pin).toBeNull();
      expect(update.$set.totp_secret).toBeNull();
      expect(update.$set.totp_enabled).toBe(false);
      expect(update.$set.fcmTokens).toEqual([]);
      expect(update.$set.is_deactivated).toBe(true);
      expect(update.$set.purged_at).toBeInstanceOf(Date);

      // bcrypt hash of random bytes — never a usable credential.
      expect(update.$set.password).toMatch(/^\$2[aby]\$/);

      // Sparse-unique fields are unset (not nulled) so the index frees them.
      expect(update.$unset).toEqual({ username: 1, referral_code: 1 });
    });

    it('revokes refresh tokens and sessions even though deactivate already did', async () => {
      await service.purgeUser('u1', purgeArgs);

      expect(refreshTokenService.revokeAllForUser).toHaveBeenCalledWith('u1');
      expect(sessionService.revokeAllSessionsForUser).toHaveBeenCalledWith('u1');
    });

    it('deletes the linked address, next of kin (and its address) and the S3 profile picture', async () => {
      nokModel.findById.mockReturnValue({
        select: jest.fn().mockReturnThis(),
        lean: jest.fn().mockResolvedValue({ address_id: 'addr-nok' }),
      });

      await service.purgeUser('u1', {
        address_id: 'addr-1',
        next_of_kin_id: 'nok-1',
        profilePicture: { key: 'profiles/u1.jpg', url: 'https://x' },
      });

      expect(addressModel.deleteOne).toHaveBeenCalledWith({ _id: 'addr-1' });
      expect(addressModel.deleteOne).toHaveBeenCalledWith({ _id: 'addr-nok' });
      expect(nokModel.deleteOne).toHaveBeenCalledWith({ _id: 'nok-1' });
      expect(nokModel.deleteMany).toHaveBeenCalledWith({ user_id: 'u1' });
      expect(storageService.deleteFile).toHaveBeenCalledWith('profiles/u1.jpg');
    });

    it('is a no-op when the record was already purged', async () => {
      userModel.updateOne.mockResolvedValue({ matchedCount: 0 });

      const ok = await service.purgeUser('u1', {
        ...purgeArgs,
        address_id: 'addr-1',
      });

      expect(ok).toBe(false);
      expect(refreshTokenService.revokeAllForUser).not.toHaveBeenCalled();
      expect(addressModel.deleteOne).not.toHaveBeenCalled();
      expect(storageService.deleteFile).not.toHaveBeenCalled();
    });
  });

  describe('handleScheduledPurges', () => {
    it('only selects deactivated, un-purged users whose grace period has elapsed', async () => {
      userModel.find = findChain([]);

      await service.handleScheduledPurges();

      const calls = userModel.find.mock.calls as unknown as [PurgeFilter][];
      const filter = calls[0][0];
      expect(filter.is_deactivated).toBe(true);
      expect(filter.purged_at).toBeNull();
      expect(filter.deletion_scheduled_for.$ne).toBeNull();
      expect(filter.deletion_scheduled_for.$lte).toBeInstanceOf(Date);
      expect(filter.deletion_scheduled_for.$lte.getTime()).toBeLessThanOrEqual(Date.now());
      expect(userModel.updateOne).not.toHaveBeenCalled();
    });

    it('purges each due user and keeps going when one fails', async () => {
      userModel.find = findChain([
        { _id: 'u1', address_id: null, next_of_kin_id: null, profilePicture: null },
        { _id: 'u2', address_id: null, next_of_kin_id: null, profilePicture: null },
        { _id: 'u3', address_id: null, next_of_kin_id: null, profilePicture: null },
      ]);
      const spy = jest
        .spyOn(service, 'purgeUser')
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(new Error('mongo hiccup'))
        .mockResolvedValueOnce(true);

      await expect(service.handleScheduledPurges()).resolves.toBeUndefined();

      expect(spy).toHaveBeenCalledTimes(3);
      expect(spy).toHaveBeenNthCalledWith(1, 'u1', expect.anything());
      expect(spy).toHaveBeenNthCalledWith(3, 'u3', expect.anything());
    });
  });
});
