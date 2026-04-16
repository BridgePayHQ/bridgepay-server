export enum TransactionMode {
  CREDIT = 'credit',
  DEBIT = 'debit',
}

export enum TransactionStatus {
  PENDING = 'pending',
  SUCCESSFUL = 'successful',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  PROCESSING = 'processing',
}

export enum TransactionType {
  TRANSFER = 'transfer',
  DEPOSIT = 'deposit',
  WITHDRAWAL = 'withdrawal',
  PAYMENT = 'payment',
  FEE = 'fee',
}

export interface ITransaction {
  id: string;
  user_id: string;
  wallet_id: string;
  amount: number;
  fee: number;
  total_amount: number;
  currency: string;
  mode: TransactionMode;
  type: TransactionType;
  status: TransactionStatus;
  reference: string;
  description?: string;
  metadata?: Record<string, any>;
  provider?: string;
  provider_reference?: string;
  created_at: Date;
  updated_at: Date;
}
