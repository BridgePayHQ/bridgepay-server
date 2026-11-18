import { ConflictException, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { UsersService } from './users.service';

type ServiceArgs = ConstructorParameters<typeof UsersService>;

describe('UsersService.createPin', () => {
  const userId = '64b000000000000000000001';
  const select = jest.fn();
  const userModel = {
    findById: jest.fn(() => ({ select })),
    updateOne: jest.fn(),
  };
  const notificationService = { enqueueNotification: jest.fn() };

  const service = new UsersService(
    userModel as unknown as ServiceArgs[0],
    ...([undefined, undefined, undefined, undefined, undefined, undefined] as unknown as [
      ServiceArgs[1],
      ServiceArgs[2],
      ServiceArgs[3],
      ServiceArgs[4],
      ServiceArgs[5],
      ServiceArgs[6],
    ]),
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
