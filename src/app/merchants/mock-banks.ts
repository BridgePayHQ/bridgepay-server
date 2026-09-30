/**
 * A short bank list for local development, used only while
 * SAFEHAVEN_MOCK_ENABLED is "true". With the real provider the list comes
 * from SafeHaven and this file is not read.
 */
export const MOCK_BANKS: ReadonlyArray<{ code: string; name: string }> = [
  { code: '000014', name: 'Access Bank' },
  { code: '000010', name: 'Ecobank' },
  { code: '000003', name: 'FCMB' },
  { code: '000007', name: 'Fidelity Bank' },
  { code: '000016', name: 'First Bank of Nigeria' },
  { code: '000013', name: 'GTBank' },
  { code: '090267', name: 'Kuda Microfinance Bank' },
  { code: '090405', name: 'Moniepoint Microfinance Bank' },
  { code: '100004', name: 'OPay' },
  { code: '100033', name: 'PalmPay' },
  { code: '000012', name: 'Stanbic IBTC Bank' },
  { code: '000001', name: 'Sterling Bank' },
  { code: '000004', name: 'United Bank for Africa' },
  { code: '000018', name: 'Union Bank' },
  { code: '000017', name: 'Wema Bank' },
  { code: '000015', name: 'Zenith Bank' },
];
