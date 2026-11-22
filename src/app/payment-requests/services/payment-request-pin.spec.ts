/**
 * Funding a payment request from the wallet needs the transaction PIN, with
 * the same attempt limit as transfers. Bank-transfer funding moves nothing
 * from the wallet, so it needs none.
 */
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { FundingMethod, PaymentRequestStatus } from '../schemas/payment-request.schema';
import { PaymentRequestsService } from './payment-requests.service';

describe('PaymentRequestsService.fund: PIN', () => {
  const userId = new Types.ObjectId().toString();
  const requestId = new Types.ObjectId().toString();
  let service: PaymentRequestsService;
  let fundViaWallet: jest.Mock;
  let initiateBankTransfer: jest.Mock;
  let select: jest.Mock;
  const userModel = {
    findById: jest.fn(() => ({ select })),
    findOneAndUpdate: jest.fn(() => ({ lean: jest.fn().mockResolvedValue({ transaction_pin_attempts: 1 }) })),
    updateOne: jest.fn(),
  };

  const failure = (dto: Record<string, unknown>) =>
    service.fund(userId, requestId, dto as never).then(
      () => {
        throw new Error('expected funding to be refused');
      },
      (err: CustomException) => err,
    );

  beforeEach(async () => {
    jest.clearAllMocks();
    select = jest.fn().mockResolvedValue({ transaction_pin: await bcrypt.hash('1234', 4) });
    fundViaWallet = jest.fn().mockResolvedValue({ status: 'funded' });
    initiateBankTransfer = jest.fn().mockResolvedValue({ status: 'funding_initiated' });
    service = Object.create(PaymentRequestsService.prototype) as PaymentRequestsService;
    Object.assign(service, {
      userModel,
      paymentRequestModel: {
        findOne: jest.fn().mockResolvedValue({ _id: requestId, status: PaymentRequestStatus.PENDING }),
      },
      fundViaWallet,
      initiateBankTransfer,
    });
  });

  it('funds from the wallet with the right PIN', async () => {
    await service.fund(userId, requestId, { funding_method: FundingMethod.WALLET, pin: '1234' });
    expect(fundViaWallet).toHaveBeenCalledTimes(1);
  });

  it('accepts the field name older app versions send', async () => {
    await service.fund(userId, requestId, { method: FundingMethod.WALLET, pin: '1234' });
    expect(fundViaWallet).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrong PIN without moving money', async () => {
    const err = await failure({ funding_method: FundingMethod.WALLET, pin: '0000' });
    expect(err.errorCode).toBe(ErrorCodes.INVALID_CREDENTIALS);
    expect(fundViaWallet).not.toHaveBeenCalled();
  });

  it('asks for the PIN when it is missing', async () => {
    const err = await failure({ funding_method: FundingMethod.WALLET });
    expect(err.errorCode).toBe(ErrorCodes.PIN_REQUIRED);
    expect(fundViaWallet).not.toHaveBeenCalled();
  });

  it('needs no PIN for a bank transfer, which moves no wallet money', async () => {
    await service.fund(userId, requestId, { funding_method: FundingMethod.BANK_TRANSFER });
    expect(initiateBankTransfer).toHaveBeenCalledTimes(1);
    expect(userModel.findById).not.toHaveBeenCalled();
  });

  it('asks how to fund when no method is given', async () => {
    const err = await failure({ pin: '1234' });
    expect(err.errorCode).toBe(ErrorCodes.VALIDATION_ERROR);
  });
});
