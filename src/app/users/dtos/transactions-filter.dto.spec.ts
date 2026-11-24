import { TransactionType } from '../../transactions/schemas/transaction.schema';
import { TransactionCategory, transactionCategoryQuery } from './transactions-filter.dto';

describe('transactionCategoryQuery', () => {
  it('keeps the transfer and payment request categories as they were', () => {
    expect(transactionCategoryQuery(TransactionCategory.BANK_TRANSFER)).toEqual({
      type: { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] },
    });
    expect(transactionCategoryQuery(TransactionCategory.PAYMENT_REQUEST)).toEqual({
      type: TransactionType.PAYMENT_REQUEST,
    });
  });

  it('matches every bill payment for "bills"', () => {
    expect(transactionCategoryQuery(TransactionCategory.BILLS)).toEqual({
      type: TransactionType.BILL_PAYMENT,
    });
  });

  it.each([
    [TransactionCategory.AIRTIME, 'airtime'],
    [TransactionCategory.DATA, 'data'],
    [TransactionCategory.ELECTRICITY, 'electricity'],
    [TransactionCategory.CABLE, 'cable'],
  ])('matches only %s bill payments by meta.bill_type', (category, billType) => {
    expect(transactionCategoryQuery(category)).toEqual({
      type: TransactionType.BILL_PAYMENT,
      'meta.bill_type': billType,
    });
  });
});
