import {
  BILL_COMMISSION_SPLIT_KEY,
  DEFAULT_BILL_COMMISSION_SPLIT,
} from '../../../bills/bill-commission';
export const DEFAULT_SETTINGS = [
  {
    key: 'payment_request_fees',
    value: [
      { min: 1,    max: 99.99,  type: 'flat',    fee: 3   },
      { min: 100,  max: 299.99, type: 'flat',    fee: 5   },
      { min: 300,  max: 499.99, type: 'percent', fee: 2   },
      { min: 500,  max: 999.99, type: 'percent', fee: 1.5 },
      { min: 1000, max: null,   type: 'percent', fee: 1   },
    ],
  },
  {
    key: 'assistant_commission_rate',
    value: { rate: 0.25 },
  },
  {
    // Bill commission: the customer's share (cashback); the rest is
    // BridgePay's, from the pricing sheet. See bills/bill-commission.ts.
    key: BILL_COMMISSION_SPLIT_KEY,
    value: DEFAULT_BILL_COMMISSION_SPLIT,
  },
  {
    key: 'platform',
    value: {
      platform_name: 'Bridgepay',
      email_address: 'hi@bridgepay.com.ng',
      number: '+234 812 9102 3283',
      logo: null,
      address: {
        street: '124 Innovation drive',
        city: 'Bridgepay HQ',
        lga: '',
        state: '',
        country: 'Nigeria',
        postal_code: ''
      }
    }
  },
  {
    key: 'uptime',
    value: {
      transfer: true,
      cardFunding: true,
      paymentAssistant: true,
      startDate: new Date('2025-12-07T00:00:00.000Z'),
      startTime: "09:30 PM",
      endDate: new Date('2025-12-07T00:00:00.000Z'),
      endTime: "09:30 PM",
      notificationTitle: "Scheduled Maintenance Alert",
      notificationMessage: "Our Platform will undergo scheduled maintenance by noon to 12:20PM"
    }
  }
];
