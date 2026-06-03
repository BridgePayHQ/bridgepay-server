export const DEFAULT_SETTINGS = [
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
