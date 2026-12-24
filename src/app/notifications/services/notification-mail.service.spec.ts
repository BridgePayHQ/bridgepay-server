import { ConfigService } from '@nestjs/config';
import { TransactionStatus } from '@common/schemas/status.schema';
import { NotificationMailService } from './notification-mail.service';
import { NotificationActivityType, type Notification } from '../schemas/notification.schema';
import { TransactionType } from '../../transactions/schemas/transaction.schema';

describe('NotificationMailService: which transactions get an email', () => {
  const user = { _id: 'u1', email: 'someone@example.com', firstname: 'Ada', lastname: 'Obi' };
  let sendMail: jest.Mock;
  let tx: Record<string, unknown> | null;
  let service: NotificationMailService;

  beforeEach(() => {
    sendMail = jest.fn().mockResolvedValue(undefined);
    tx = null;
    const userModel = { findById: jest.fn().mockResolvedValue(user) };
    const transactionModel = { findById: jest.fn().mockImplementation(() => Promise.resolve(tx)) };
    service = new NotificationMailService(
      { sendMail } as never,
      { get: (_k: string, d?: unknown) => d } as unknown as ConfigService,
      userModel as never,
      {} as never,
      transactionModel as never,
    );
  });

  const notice = (activity: NotificationActivityType) =>
    ({
      receiver_id: 'u1',
      activity_type: activity,
      title: 'Alert',
      message: 'Something happened',
      reference_id: 'tx1',
      reference_type: 'transaction',
    }) as unknown as Notification;

  const transaction = (type: TransactionType, extra: Record<string, unknown> = {}) => ({
    _id: 'tx1',
    type,
    status: TransactionStatus.COMPLETED,
    amount: 50_000,
    reference: 'REF1',
    meta: {},
    created_at: new Date(),
    ...extra,
  });

  it('sends no email for a completed airtime, data or electricity payment', async () => {
    tx = transaction(TransactionType.BILL_PAYMENT, { meta: { bill_label: 'Airtime' } });
    await service.handleNotificationEmail(notice(NotificationActivityType.TRANSFER));
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('still emails a completed bank transfer', async () => {
    tx = transaction(TransactionType.BANK_TRANSFER);
    await service.handleNotificationEmail(notice(NotificationActivityType.TRANSFER));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((sendMail.mock.calls[0] as [{ subject: string }])[0].subject).toContain('Debit Alert');
  });

  it('still emails money received', async () => {
    tx = transaction(TransactionType.BOOK_TRANSFER);
    await service.handleNotificationEmail(notice(NotificationActivityType.CREDIT));
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect((sendMail.mock.calls[0] as [{ subject: string }])[0].subject).toContain('Credit Alert');
  });
});
