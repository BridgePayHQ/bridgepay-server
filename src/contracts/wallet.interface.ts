export interface IWallet {
  id: string;
  user_id: string;
  wallet_name: string;
  currency_id: string;
  balance: number;
  account_id?: string;
  created_at: Date;
  updated_at: Date;
}
