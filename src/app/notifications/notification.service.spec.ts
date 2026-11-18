import { Types } from 'mongoose';
import { NotificationService } from './notification.service';
import { NotificationActivityType } from './schemas/notification.schema';

/**
 * Deduplication: the same event is sent once, but different events about the
 * same thing (one payment request's steps) are all sent.
 */
describe('NotificationService.enqueueNotification', () => {
  const saved: Record<string, unknown>[] = [];
  const model = {
    findOne: jest.fn((query: Record<string, unknown>) =>
      Promise.resolve(
        saved.find(
          (n) =>
            n.receiver_id === query.receiver_id &&
            n.activity_type === query.activity_type &&
            String(n.reference_id) === String(query.reference_id) &&
            (query.title === undefined || n.title === query.title),
        ) ?? null,
      ),
    ),
    create: jest.fn((doc: Record<string, unknown>) => {
      const created = { ...doc, _id: new Types.ObjectId() };
      saved.push(created);
      return Promise.resolve(created);
    }),
  };
  const queue = { add: jest.fn(() => Promise.resolve()) };
  const gateway = { sendToUser: jest.fn(), sendToRoom: jest.fn() };
  const service = new NotificationService(queue as never, model as never, gateway as never);

  const requestId = new Types.ObjectId().toString();
  const base = {
    receiver_id: 'user-1',
    activity_type: NotificationActivityType.TRANSFER,
    reference_id: requestId,
    reference_type: 'payment_request',
  };

  beforeEach(() => {
    saved.length = 0;
    jest.clearAllMocks();
  });

  it('sends each step of one payment request', async () => {
    await service.enqueueNotification({ ...base, title: 'Request Processing', message: 'a' });
    await service.enqueueNotification({
      ...base,
      title: 'Action Required: Confirm Your Payment',
      message: 'b',
    });
    expect(model.create).toHaveBeenCalledTimes(2);
    expect(queue.add).toHaveBeenCalledTimes(2);
  });

  it('sends the same event once (e.g. API response and webhook)', async () => {
    await service.enqueueNotification({ ...base, title: 'Transfer Successful', message: 'a' });
    await service.enqueueNotification({ ...base, title: 'Transfer Successful', message: 'a' });
    expect(model.create).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('does not deduplicate other activity types', async () => {
    const security = { ...base, activity_type: NotificationActivityType.SECURITY };
    await service.enqueueNotification({ ...security, title: 'New Login Detected', message: 'a' });
    await service.enqueueNotification({ ...security, title: 'New Login Detected', message: 'a' });
    expect(model.create).toHaveBeenCalledTimes(2);
  });
});
