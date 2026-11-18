import { ConflictException, HttpStatus, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UsersService } from './users.service';

type ServiceArgs = ConstructorParameters<typeof UsersService>;

describe('UsersService PINs', () => {
  const userId = '64b000000000000000000001';
  const select = jest.fn();
  const userModel = {
    findById: jest.fn(() => ({ select })),
    findByIdAndUpdate: jest.fn(() => ({ select })),
    updateOne: jest.fn(),
  };
  const notificationService = { enqueueNotification: jest.fn() };
  const otpService = { isExpired: jest.fn() };

  const service = new UsersService(
    userModel as unknown as ServiceArgs[0],
    undefined as unknown as ServiceArgs[1],
    undefined as unknown as ServiceArgs[2],
    undefined as unknown as ServiceArgs[3],
    undefined as unknown as ServiceArgs[4],
    otpService as unknown as ServiceArgs[5],
    undefined as unknown as ServiceArgs[6],
    notificationService as unknown as ServiceArgs[7],
    ...([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ] as unknown as [
      ServiceArgs[8],
      ServiceArgs[9],
      ServiceArgs[10],
      ServiceArgs[11],
      ServiceArgs[12],
      ServiceArgs[13],
      ServiceArgs[14],
    ]),
  );

  beforeEach(() => {
    jest.clearAllMocks();
    userModel.updateOne.mockResolvedValue({ matchedCount: 1 });
  });

  describe('resetPin', () => {
    const otpUser = (attempts: number) => ({
      security_otp: '123456',
      security_otp_expires_at: new Date(),
      security_otp_attempts: attempts,
    });
    const failure = (otp: string) =>
      service.resetPin(userId, otp, '4321').then(
        () => {
          throw new Error('expected the reset to be refused');
        },
        (err: CustomException) => err,
      );

    beforeEach(() => otpService.isExpired.mockReturnValue(false));

    it('counts a wrong code without using a 401', async () => {
      select.mockResolvedValue(otpUser(1));

      const err = await failure('000000');

      expect(userModel.findByIdAndUpdate).toHaveBeenCalledWith(
        userId,
        { $inc: { security_otp_attempts: 1 } },
        { new: true },
      );
      expect(err.getStatus()).toBe(HttpStatus.FORBIDDEN);
      expect(userModel.updateOne).not.toHaveBeenCalled();
    });

    it('cancels the code on the fifth wrong try', async () => {
      select.mockResolvedValue(otpUser(5));

      const err = await failure('000000');

      expect(err.errorCode).toBe(ErrorCodes.OTP_ATTEMPTS_EXCEEDED);
      expect(userModel.updateOne).toHaveBeenCalledWith(
        { _id: userId },
        {
          $unset: { security_otp: 1, security_otp_expires_at: 1 },
          $set: { security_otp_attempts: 0 },
        },
      );
    });

    it('refuses the right code once attempts are used up', async () => {
      select.mockResolvedValue(otpUser(6));

      expect((await failure('123456')).errorCode).toBe(ErrorCodes.OTP_ATTEMPTS_EXCEEDED);
    });

    it('refuses an expired code without a 401', async () => {
      select.mockResolvedValue(otpUser(1));
      otpService.isExpired.mockReturnValue(true);

      const err = await failure('123456');

      expect(err.getStatus()).toBe(HttpStatus.BAD_REQUEST);
      expect(err.errorCode).toBe(ErrorCodes.TOKEN_EXPIRED);
    });

    it('sets the new PIN and lifts any lock', async () => {
      select.mockResolvedValue(otpUser(1));

      await service.resetPin(userId, '123456', '4321');

      const [, update] = userModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: Record<string, unknown>; $unset: Record<string, unknown> },
      ];
      await expect(
        bcrypt.compare('4321', update.$set.transaction_pin as string),
      ).resolves.toBe(true);
      expect(update.$set).toMatchObject({
        transaction_pin_attempts: 0,
        transaction_pin_lock_count: 0,
        security_otp_attempts: 0,
      });
      expect(update.$unset).toEqual({
        transaction_pin_locked_until: 1,
        security_otp: 1,
        security_otp_expires_at: 1,
      });
    });
  });

  it('stores a hash of the first PIN, only if none exists yet', async () => {
    select.mockResolvedValue({ transaction_pin: null });

    await service.createPin(userId, '1234');

    expect(select).toHaveBeenCalledWith('+transaction_pin');
    const [filter, update] = userModel.updateOne.mock.calls[0] as [
      Record<string, unknown>,
      { transaction_pin: string },
    ];
    expect(filter).toEqual({ _id: userId, transaction_pin: null });
    expect(update.transaction_pin).not.toBe('1234');
    await expect(bcrypt.compare('1234', update.transaction_pin)).resolves.toBe(true);
    expect(notificationService.enqueueNotification).toHaveBeenCalledTimes(1);
  });

  it('refuses to replace an existing PIN', async () => {
    select.mockResolvedValue({ transaction_pin: 'existing-hash' });

    await expect(service.createPin(userId, '1234')).rejects.toBeInstanceOf(ConflictException);

    expect(userModel.updateOne).not.toHaveBeenCalled();
    expect(notificationService.enqueueNotification).not.toHaveBeenCalled();
  });

  it('refuses when another request sets the PIN first', async () => {
    select.mockResolvedValue({ transaction_pin: null });
    userModel.updateOne.mockResolvedValue({ matchedCount: 0 });

    await expect(service.createPin(userId, '1234')).rejects.toBeInstanceOf(ConflictException);

    expect(notificationService.enqueueNotification).not.toHaveBeenCalled();
  });

  it('reports a missing user', async () => {
    select.mockResolvedValue(null);

    await expect(service.createPin(userId, '1234')).rejects.toBeInstanceOf(NotFoundException);

    expect(userModel.updateOne).not.toHaveBeenCalled();
  });
});
