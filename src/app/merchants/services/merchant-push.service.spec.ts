import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { Merchant } from '../schemas/merchant.schema';
import { MerchantUser } from '../schemas/merchant-user.schema';
import { MerchantPushService } from './merchant-push.service';

const sendPushNotificationsAsync = jest.fn();
jest.mock('@common/utils/load-expo-sdk', () => ({
  loadExpoServerSdk: () =>
    Promise.resolve({
      Expo: class {
        static isExpoPushToken(t: unknown) {
          return typeof t === 'string' && t.startsWith('ExponentPushToken[');
        }
        chunkPushNotifications<T>(messages: T[]) {
          return [messages];
        }
        sendPushNotificationsAsync = sendPushNotificationsAsync;
      },
    }),
}));

const merchantId = new Types.ObjectId().toString();
const staffId = new Types.ObjectId().toString();
const PHONE_A = 'ExponentPushToken[aaaa]';
const PHONE_B = 'ExponentPushToken[bbbb]';

describe('MerchantPushService', () => {
  const merchantModel = { findById: jest.fn() };
  const merchantUserModel = {
    find: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
    updateMany: jest.fn(),
  };
  let service: MerchantPushService;

  const pushSetting = (on: boolean) =>
    merchantModel.findById.mockReturnValue({
      select: () => ({
        lean: () => Promise.resolve({ push_notifications: on }),
      }),
    });
  const staffWithTokens = (tokens: string[]) =>
    merchantUserModel.find.mockReturnValue({
      select: () => ({
        lean: () => Promise.resolve([{ push_tokens: tokens }]),
      }),
    });

  beforeEach(async () => {
    jest.clearAllMocks();
    sendPushNotificationsAsync.mockResolvedValue([{ status: 'ok', id: 't1' }]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantPushService,
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        {
          provide: getModelToken(MerchantUser.name),
          useValue: merchantUserModel,
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantPushService);
  });

  it("pushes a team notice to every phone when the organisation's setting is on", async () => {
    pushSetting(true);
    staffWithTokens([PHONE_A, PHONE_B]);

    await service.send({
      merchantId,
      title: 'Payment received',
      body: '₦5,000',
    });

    const [messages] = sendPushNotificationsAsync.mock.calls[0] as [
      { to: string; title: string; data: Record<string, string> }[],
    ];
    expect(messages.map((m) => m.to)).toEqual([PHONE_A, PHONE_B]);
    expect(messages[0]).toMatchObject({
      title: 'Payment received',
      data: { screen: 'notifications' },
    });
  });

  it('sends nothing when the organisation turned pushes off', async () => {
    pushSetting(false);
    staffWithTokens([PHONE_A]);
    await service.send({ merchantId, title: 'Payment received', body: 'x' });
    expect(sendPushNotificationsAsync).not.toHaveBeenCalled();
  });

  it('always sends a personal security notice', async () => {
    pushSetting(false);
    staffWithTokens([PHONE_A]);
    await service.send({
      merchantId,
      staffId,
      title: 'Passcode reset',
      body: 'x',
      alwaysSend: true,
    });
    expect(sendPushNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(merchantModel.findById).not.toHaveBeenCalled();
  });

  it('forgets a phone Expo says is no longer registered', async () => {
    pushSetting(true);
    staffWithTokens([PHONE_A]);
    sendPushNotificationsAsync.mockResolvedValue([
      {
        status: 'error',
        message: 'gone',
        details: { error: 'DeviceNotRegistered' },
      },
    ]);
    await service.send({ merchantId, title: 't', body: 'b' });
    expect(merchantUserModel.updateMany).toHaveBeenCalledWith(
      { push_tokens: PHONE_A },
      { $pull: { push_tokens: PHONE_A } },
    );
  });

  it('gives a phone to one person at a time and ignores junk tokens', async () => {
    merchantUserModel.findById.mockReturnValue({
      select: () => ({
        lean: () => Promise.resolve({ push_tokens: [PHONE_A] }),
      }),
    });
    await service.registerToken(staffId, PHONE_A);
    expect(merchantUserModel.updateMany).toHaveBeenCalledWith(
      { _id: { $ne: staffId }, push_tokens: PHONE_A },
      { $pull: { push_tokens: PHONE_A } },
    );

    jest.clearAllMocks();
    await service.registerToken(staffId, 'not-a-token');
    expect(merchantUserModel.updateOne).not.toHaveBeenCalled();
  });
});
