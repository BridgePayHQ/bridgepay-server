import {
  AuthMethod,
  FallbackStrategy,
  LogLevel,
  SystemConfigurationData,
} from './interfaces/config.interface';

export default (): { systemConfiguration: SystemConfigurationData } => ({
  systemConfiguration: {
    systemSettings: {
      environment:
        process.env.NODE_ENV !== 'development' ? 'production' : 'development',
      maintenanceMode: false,
      systemVersion: '1.0.0',
      timezone: process.env.DEFAULT_TIMEZONE || 'UTC',
      defaultCurrency: process.env.DEFAULT_CURRENCY || 'NGN',
      supportedCurrencies: ['USD', 'NGN'],
      apiVersion: process.env.DEFAULT_API_VERSION || 'v1',
      defaultProvider: 'sudo',
    },

    bankTransferDetails: {
      bankName: 'Bridge Bank',
      accountNumber: '0123456789',
      accountName: 'BridgePay Transfer Account',
      sortCode: '010101',
      swiftCode: 'BRDGXYZ',
      iban: 'GB29NWBK60161331926819',
      instructions:
        'Please include your Payment Reference ID in the transfer description',
    },

    providerFunctionPreferences: {
      // Customer / Business
      createCustomer: ['sudo'],
      getCustomer: ['sudo'],
      getCustomers: ['sudo'],
      updateCustomer: ['sudo'],

      // KYC
      upgradeCustomerTier1: ['maplerad'],
      upgradeCustomerTier2: ['maplerad'],

      // Account & Wallet
      createMainAccount: ['sudo'],
      createCustomerAccount: ['sudo', 'maplerad', 'safehaven'],
      getAccounts: ['sudo'],
      getAccount: ['sudo'],
      getAccountBalance: ['sudo'],
      getAccountTransactions: ['sudo'],
      exportAccountTransactions: ['sudo'],

      // Cards
      createCard: ['sudo', 'maplerad'],
      getCards: ['sudo', 'maplerad'],
      getCard: ['sudo', 'maplerad'],
      getCustomerCard: ['sudo', 'maplerad'],
      getCardToken: ['sudo', 'maplerad'],
      getCardPan: ['sudo', 'maplerad'],
      getCardCVV2: ['sudo', 'maplerad'],
      getCardDefaultPIN: ['sudo', 'maplerad'],
      updateCard: ['sudo', 'maplerad'],
      changeCardPIN: ['sudo', 'maplerad'],

      // Transactions
      getAllCardTransactions: ['sudo', 'maplerad'],
      getCardTransactions: ['sudo', 'maplerad'],
      getTransaction: ['sudo', 'maplerad'],
      updateTransaction: ['sudo', 'maplerad'],

      // Payments / Transfers
      fundORWidthdraw: ['sudo', 'maplerad'],
      localPayment: ['maplerad', 'safehaven'],
      usPayment: ['maplerad'],
      getTransfers: ['maplerad', 'safehaven'],
      verifyTransfer: ['maplerad', 'safehaven'],
      getTransactionById: ['maplerad'],
      getBanks: ['safehaven'],
      nameEnquiry: ['safehaven'],

      // Authorizations
      getAllCardAuthorizations: ['sudo', 'maplerad'],
      getCardAuthorizations: ['sudo', 'maplerad'],
      getAuthorization: ['sudo', 'maplerad'],
      updateAuthorization: ['sudo', 'maplerad'],

      // Disputes
      createDispute: ['sudo'],
      updateDispute: ['sudo'],
      getAllDisputes: ['sudo'],
      getDispute: ['sudo'],
    },

    providers: {
      maplerad: {
        name: 'Maplerad',
        baseUrl:
          (process.env.NODE_ENV !== 'development'
            ? process.env.MAPLERAD_URL
            : process.env.MAPLERAD_SANDBOX_URL) || '',
        authMethod: 'Bearer Token' as AuthMethod,
        healthCheckEndpoint: 'https://api.maplerad.com/ping',
        supportedCurrencies: ['USD', 'NGN'],
        cardTypes: ['VIRTUAL', 'PHYSICAL'],
        supportedFunctions: {
          createCustomer: {
            endpoint: '/customers',
            method: 'POST',
            requiredFields: ['first_name', 'last_name', 'email'],
          },
          enrollCustomer: {
            endpoint: '/customers/enroll',
            method: 'POST',
            requiredFields: ['customer_id', 'bvn'],
          },
          upgradeCustomerTier1: {
            endpoint: '/customers/upgrade/tier1',
            method: 'PATCH',
            requiredFields: ['customer_id', 'bvn'],
          },
          upgradeCustomerTier2: {
            endpoint: '/customers/upgrade/tier2',
            method: 'PATCH',
            requiredFields: ['customer_id', 'identity_type', 'identity_number'],
          },
          updateCustomer: {
            endpoint: '/customers/update',
            method: 'PATCH',
            requiredFields: ['customer_id'],
          },
          getCustomer: {
            endpoint: '/customers/{id}',
            method: 'GET',
            requiredFields: ['id'],
          },
          createCard: {
            endpoint: '/issuing',
            method: 'POST',
            requiredFields: ['customer_id', 'card_type'],
          },
          fundCard: {
            endpoint: '/issuing/{id}/fund',
            method: 'POST',
            requiredFields: ['id', 'amount'],
          },
          withdrawFromCard: {
            endpoint: '/issuing/{id}/withdraw',
            method: 'POST',
            requiredFields: ['id', 'amount'],
          },
          getCard: {
            endpoint: '/issuing/{id}',
            method: 'GET',
            requiredFields: ['id'],
          },
          getCardTransactions: {
            endpoint: '/issuing/{id}/transactions',
            method: 'GET',
            requiredFields: ['id'],
          },
          freezeCard: {
            endpoint: '/issuing/{id}/freeze',
            method: 'PATCH',
            requiredFields: ['id'],
          },
          unfreezeCard: {
            endpoint: '/issuing/{id}/unfreeze',
            method: 'PATCH',
            requiredFields: ['id'],
          },
          createCustomerAccount: {
            endpoint: '/collections/virtual-account',
            method: 'POST',
            requiredFields: ['customer_id', 'currency'],
          },
          getBanks: {
            endpoint: '/institutions',
            method: 'GET',
            requiredFields: [],
          },
          getFxQuote: {
            endpoint: '/fx/quote',
            method: 'POST',
            requiredFields: [
              'source_currency',
              'destination_currency',
              'amount',
            ],
          },
          exchangeFx: {
            endpoint: '/fx',
            method: 'POST',
            requiredFields: [
              'source_currency',
              'destination_currency',
              'amount',
            ],
          },
          getFxHistory: {
            endpoint: '/fx',
            method: 'GET',
            requiredFields: [],
          },
          localPayment: {
            endpoint: '/transfers',
            method: 'POST',
            requiredFields: [
              'account_number',
              'bank_code',
              'amount',
              'reason',
              'currency',
            ],
          },
          usPayment: {
            endpoint: '/transfers/usd',
            method: 'POST',
            requiredFields: [
              'routing_number',
              'account_number',
              'account_type',
              'amount',
              'narration',
            ],
          },
          getTransfers: {
            endpoint: '/transfers',
            method: 'GET',
            requiredFields: [],
          },
          verifyTransfer: {
            endpoint: '/transfers/{id}',
            method: 'GET',
            requiredFields: ['transfer_id'],
          },
          getTransactionById: {
            endpoint: '/transactions/{id}',
            method: 'GET',
            requiredFields: ['id'],
          },
        },
      },

      safehaven: {
        name: 'SafeHaven',
        baseUrl:
          (process.env.NODE_ENV !== 'development'
            ? process.env.SAFEHAVEN_URL
            : process.env.SAFEHAVEN_SANDBOX_URL) || '',
        authMethod: 'Bearer Token' as AuthMethod,
        authToken: '',
        refreshToken: '',
        healthCheckEndpoint:
          (process.env.SAFEHAVEN_SANDBOX_URL || '') + '/ping',
        supportedCurrencies: ['NGN'],
        cardTypes: ['VIRTUAL', 'PHYSICAL'],
        supportedFunctions: {
          createCustomerAccount: {
            endpoint: '/accounts/sub-accounts/individual',
            method: 'POST',
            requiredFields: ['first_name', 'last_name', 'email', 'phone'],
          },
          getAccounts: {
            endpoint: '/accounts',
            method: 'GET',
            requiredFields: [],
          },
          getAccount: {
            endpoint: '/accounts/{id}',
            method: 'GET',
            requiredFields: ['id'],
          },
          getBanks: {
            endpoint: '/transfers/banks',
            method: 'GET',
            requiredFields: [],
          },
          nameEnquiry: {
            endpoint: '/transfers/name-enquiry',
            method: 'POST',
            requiredFields: ['account_number', 'bank_code'],
          },
          localPayment: {
            endpoint: '/transfers',
            method: 'POST',
            requiredFields: [
              'account_number',
              'bank_code',
              'amount',
              'narration',
            ],
          },
          verifyTransfer: {
            endpoint: '/transfers/status',
            method: 'POST',
            requiredFields: ['id'],
          },
          getTransfers: {
            endpoint: '/transfers',
            method: 'GET',
            requiredFields: [],
          },
        },
      },

      sudo: {
        name: 'Sudo',
        baseUrl:
          (process.env.NODE_ENV !== 'development'
            ? process.env.SUDO_API_URL
            : process.env.SUDO_SANDBOX_API_URL) || '',
        authMethod: 'Bearer Token' as AuthMethod,
        healthCheckEndpoint: '/',
        supportedCurrencies: ['USD', 'NGN'],
        cardTypes: ['VIRTUAL', 'PHYSICAL'],
        supportedFunctions: {
          createCustomer: {
            endpoint: '/customers',
            method: 'POST',
            requiredFields: [
              'type',
              'name',
              'status',
              'individual',
              'billingAddress',
            ],
          },
          getCustomers: {
            endpoint: '/customers',
            method: 'GET',
            requiredFields: [],
          },
          getCustomer: {
            endpoint: '/customers/{customerId}',
            method: 'GET',
            requiredFields: ['customerId'],
          },
          updateCustomer: {
            endpoint: '/customers/{customerId}',
            method: 'PUT',
            requiredFields: ['customerId'],
          },
          createCard: {
            endpoint: '/cards',
            method: 'POST',
            requiredFields: ['customerId', 'type', 'currency', 'status'],
          },
          getCards: {
            endpoint: '/cards',
            method: 'GET',
            requiredFields: [],
          },
          getCard: {
            endpoint: '/cards/{cardId}',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getCustomerCard: {
            endpoint: '/cards/customer/{customerId}',
            method: 'GET',
            requiredFields: ['customerId'],
          },
          getCardToken: {
            endpoint: '/cards/{cardId}/token',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getCardPan: {
            endpoint: '/cards/{cardId}/secure-data/number',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getCardCVV2: {
            endpoint: '/cards/{cardId}/secure-data/cvv2',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getCardDefaultPIN: {
            endpoint: '/cards/{cardId}/secure-data/defaultPin',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          updateCard: {
            endpoint: '/card/{cardId}',
            method: 'PUT',
            requiredFields: ['cardId'],
          },
          changeCardPIN: {
            endpoint: '/card/{cardId}/pin',
            method: 'PUT',
            requiredFields: ['cardId', 'oldPin', 'newPin'],
          },
          getAllCardTransactions: {
            endpoint: '/cards/transactions',
            method: 'GET',
            requiredFields: [],
          },
          getCardTransactions: {
            endpoint: '/cards/{cardId}/transactions',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getTransaction: {
            endpoint: '/cards/transactions/{transactionId}',
            method: 'GET',
            requiredFields: ['transactionId'],
          },
          updateTransaction: {
            endpoint: '/cards/transactions/{transactionId}',
            method: 'PUT',
            requiredFields: ['transactionId', 'metadata'],
          },
          getAllCardAuthorizations: {
            endpoint: '/cards/authorizations',
            method: 'GET',
            requiredFields: [],
          },
          getCardAuthorizations: {
            endpoint: '/cards/{cardId}/authorizations',
            method: 'GET',
            requiredFields: ['cardId'],
          },
          getAuthorization: {
            endpoint: '/cards/authorizations/{authorizationId}',
            method: 'GET',
            requiredFields: ['authorizationId'],
          },
          updateAuthorization: {
            endpoint: '/cards/authorizations/{authorizationId}',
            method: 'PUT',
            requiredFields: ['authorizationId', 'metadata'],
          },
          createMainAccount: {
            endpoint: '/accounts',
            method: 'POST',
            requiredFields: ['currency', 'type', 'accountType'],
          },
          createCustomerAccount: {
            endpoint: '/accounts',
            method: 'POST',
            requiredFields: ['customerId', 'currency', 'type', 'accountType'],
          },
          getAccounts: {
            endpoint: '/accounts',
            method: 'GET',
            requiredFields: [],
          },
          getAccount: {
            endpoint: '/accounts/{accountId}',
            method: 'GET',
            requiredFields: ['accountId'],
          },
          getAccountBalance: {
            endpoint: '/accounts/{accountId}/balance',
            method: 'GET',
            requiredFields: ['accountId'],
          },
          getAccountTransactions: {
            endpoint: '/accounts/{accountId}/transactions',
            method: 'GET',
            requiredFields: ['accountId'],
          },
          exportAccountTransactions: {
            endpoint: '/accounts/{accountId}/transactions/export',
            method: 'GET',
            requiredFields: ['accountId'],
          },
          fundORWidthdraw: {
            endpoint: '/accounts/transfer',
            method: 'POST',
            requiredFields: [
              'debitAccountId',
              'creditAccountId',
              'amount',
              'paymentReference',
              'narration',
            ],
          },
          createDispute: {
            endpoint: '/cards/disputes',
            method: 'POST',
            requiredFields: [
              'transactionId',
              'reason',
              'explanation',
              'metadata',
            ],
          },
          updateDispute: {
            endpoint: '/cards/disputes',
            method: 'POST',
            requiredFields: [
              'transactionId',
              'reason',
              'explanation',
              'metadata',
            ],
          },
          getAllDisputes: {
            endpoint: '/cards/disputes',
            method: 'GET',
            requiredFields: [],
          },
          getDispute: {
            endpoint: '/cards/disputes/{id}',
            method: 'GET',
            requiredFields: ['id'],
          },
        },
      },
    },

    globalConfiguration: {
      defaultTimeout: 10000,
      retryAttempts: 3,
      logLevel: (process.env.DEFAULT_LOG_LEVEL as LogLevel) || 'info',
      errorHandling: {
        fallbackStrategy: 'skipProvider' as FallbackStrategy,
        notificationThreshold: 5,
      },
    },

    securityConfiguration: {
      encryptionMethod: process.env.DEFAULT_ENCRYPTION_METHOD || 'aes256',
      tokenRotation: {
        enabled: process.env.TOKEN_ROTATION_ENABLED === 'true',
        interval: process.env.TOKEN_ROTATION_INTERVAL || '30d',
      },
      ipWhitelist: process.env.IP_WHITELIST
        ? process.env.IP_WHITELIST.split(',')
        : [],
    },

    providerHealthConfiguration: {
      healthCheckInterval: 300000,
      successRateThreshold: {
        warning: 0.9,
        critical: 0.75,
      },
      responseTimeThreshold: {
        warning: 500,
        critical: 1000,
      },
      automaticFailover: true,
      notificationChannels: ['email'],
    },

    lastModified: new Date(),
    modifiedBy: 'system_initializer',
    version: 1,
  },
});
