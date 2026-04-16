# SafeHaven Implementation in BridgePay Project

## Overview

This document explains how SafeHaven is integrated into the BridgePay backend to facilitate bank transfers and payment processing.

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                        BridgePay Architecture                            │
└─────────────────────────────────────────────────────────────────────────┘

┌─────────────────┐
│   Controllers   │  ← Entry points for API requests
│                 │
│  - Payment      │
│    Requests     │
│  - Transfer     │
│    Controller   │
└────────┬────────┘
         │
         ↓
┌─────────────────┐
│   Services      │  ← Business logic layer
│                 │
│  - Payment      │
│    Request      │
│    Service      │
│  - SafeHaven    │
│    Transfer     │
│    Service      │
└────────┬────────┘
         │
         ↓
┌─────────────────┐
│ HTTP Services   │  ← API integration layer
│                 │
│  - SafeHaven    │
│    Service      │
│                 │
│  Resources:     │
│   - Transfers   │
│   - Accounts    │
│   - Webhooks    │
│   - Auth        │
└─────────────────┘
         │
         ↓
┌─────────────────┐
│  SafeHaven API  │  ← External service
└─────────────────┘
```

---

## Key Components

### 1. **SafeHavenService** (`src/common/http/safehaven/safehaven.service.ts`)

**Purpose**: Core HTTP client for communicating with SafeHaven API

**Features**:

- Creates dedicated Axios instance with proper configuration
- Handles OAuth token injection via Token Provider pattern
- Implements request/response interceptors for logging
- Provides error handling and exception mapping
- Manages environment-specific configuration (sandbox vs production)

**Key Methods**:

```typescript
public transfers(): TransfersResource
public accounts(): AccountsResource
public webhooks(): WebhooksResource
public auth(): AuthResource
```

**Configuration**:

```typescript
// Environment variables used:
SAFEHAVEN_SANDBOX_URL=https://api.sandbox.safehavenmfb.com
SAFEHAVEN_SANDBOX_SECRET_KEY=your-api-key
SAFEHAVEN_SANDBOX_CLIENT_ID=your-client-id
SAFEHAVEN_SANDBOX_OAUTH_CLIENT_PRIVATE_KEY=your-private-key
```

---

### 2. **TransfersResource** (`src/common/http/safehaven/resources/transfers/`)

**Purpose**: Handles all transfer-related API operations

**Key Operations**:

| Method                | Endpoint                       | Purpose                        |
| --------------------- | ------------------------------ | ------------------------------ |
| `getBanks()`          | `GET /transfers/banks`         | Fetch list of supported banks  |
| `nameEnquiry()`       | `POST /transfers/name-enquiry` | Verify account name            |
| `transfer()`          | `POST /transfers`              | Initiate bank transfer         |
| `getTransferStatus()` | `POST /transfers/status`       | Check transfer status          |
| `getTransfers()`      | `GET /transfers`               | List all transfers (paginated) |

**Example Usage**:

```typescript
// Get banks
const banks = await safeHavenService.transfers().getBanks();

// Verify account
const verification = await safeHavenService.transfers().nameEnquiry({
  account_number: '0123456789',
  bank_code: '058',
});

// Make transfer
const transfer = await safeHavenService.transfers().transfer({
  account_number: '0123456789',
  bank_code: '058',
  amount: 500000, // ₦5,000.00 in kobo
  narration: 'Payment for services',
  reference: 'BP-TXN-123456',
});
```

---

### 3. **SafeHavenTransferService** (`src/app/transactions/services/transfers/`)

**Purpose**: Business logic layer for bank transfers

**Features**:

- Converts amounts between Naira and Kobo (1 Naira = 100 Kobo)
- Standardizes transfer status across providers
- Provides user-friendly interface for transfer operations
- Handles pagination for transfer listing
- Maps SafeHaven responses to internal format

**Status Mapping**:

```typescript
SafeHaven Status    →  Internal Status
─────────────────────────────────────
Completed           →  success
Success/Successful  →  success
Failed/Rejected     →  failed
Pending/Processing  →  pending
```

**Example**:

```typescript
// Business-friendly interface
const result = await safeHavenTransferService.transferFunds({
  account_number: '0123456789',
  bank_code: '058',
  amount: 5000, // In Naira (not kobo!)
  narration: 'Salary payment'
});

// Result format:
{
  status: 'success',
  transaction_id: 'sh_abc123',
  reference: 'BP-TXN-123',
  amount: 5000,
  fee: 10,
  currency: 'NGN',
  message: 'Transfer successful',
  created_at: '2025-11-10T12:00:00Z'
}
```

---

### 4. **Payment Requests Integration** (`src/app/payment-requests/services/`)

**Purpose**: Uses SafeHaven to process payment requests

**Workflow**:

```
User creates payment request
        ↓
Payment assistant processes payment
        ↓
System fetches recipient bank details
        ↓
SafeHaven verifies account name
        ↓
SafeHaven initiates transfer
        ↓
Transaction record created
        ↓
Status updated via webhook
```

**Code Flow**:

```typescript
// In PaymentRequestsService

// 1. Get bank details
const banks = await this.safeHavenService.transfers().getBanks();

// 2. Verify account
const verificationResult = await this.safeHavenService.transfers().nameEnquiry({
  account_number: bankDetails.accountNumber,
  bank_code: bankDetails.bankCode,
});

// 3. Initiate transfer
const transferResult = await this.safeHavenService.transfers().transfer({
  account_number: bankDetails.accountNumber,
  bank_code: bankDetails.bankCode,
  amount: Math.round(amount * 100), // Convert to kobo
  narration: `Payment for ${paymentRequest.title}`,
  reference: Transaction.generateReference(),
});

// 4. Create transaction record
const transaction = await this.transactionModel.create({
  provider: 'safehaven',
  reference: transferResult.reference,
  amount: amount,
  status: 'pending',
  // ... other fields
});
```

---

## Authentication Flow

### OAuth 2.0 Client Credentials Flow

```
┌────────────────────────────────────────────────────────┐
│           SafeHaven OAuth Authentication               │
└────────────────────────────────────────────────────────┘

1. Generate JWT (Client Assertion)
   ┌─────────────────────────────────────────┐
   │ Payload:                                 │
   │  - iss: your-app.com                    │
   │  - sub: CLIENT_ID                       │
   │  - aud: https://api.safehavenmfb.com    │
   │  - iat: current_timestamp               │
   │  - exp: timestamp + 6_hours             │
   └─────────────────────────────────────────┘
   ↓
   Sign with RSA Private Key (RS256)
   ↓
2. Exchange JWT for Access Token
   ┌─────────────────────────────────────────┐
   │ POST /oauth2/token                      │
   │ {                                       │
   │   grant_type: "client_credentials",     │
   │   client_id: "YOUR_CLIENT_ID",          │
   │   client_assertion_type: "jwt-bearer",  │
   │   client_assertion: "eyJhbGci..."       │
   │ }                                       │
   └─────────────────────────────────────────┘
   ↓
3. Receive Access Token
   ┌─────────────────────────────────────────┐
   │ {                                       │
   │   access_token: "eyJhbGci...",          │
   │   token_type: "Bearer",                 │
   │   expires_in: 3600                      │
   │ }                                       │
   └─────────────────────────────────────────┘
   ↓
4. Use Token in API Requests
   ┌─────────────────────────────────────────┐
   │ Authorization: Bearer eyJhbGci...       │
   └─────────────────────────────────────────┘
```

**Implementation**:

```typescript
// Token Provider Pattern
const tokenProvider = {
  async getToken(): Promise<string> {
    // Generate JWT
    const jwt = generateJWT();

    // Exchange for access token
    const response = await axios.post('/oauth2/token', {
      grant_type: 'client_credentials',
      client_id: clientId,
      client_assertion_type:
        'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: jwt,
    });

    return response.data.access_token;
  },
};

// Inject into SafeHavenService
const safeHavenService = new SafeHavenService(configService, tokenProvider);
```

---

## Real-World Usage Example

### Scenario: Processing a Payment Request

**User Story**: A payment assistant needs to pay ₦25,000 to a beneficiary

**Step-by-Step**:

```typescript
// 1. User submits payment request
POST /api/payment-requests
{
  "title": "Netflix Subscription",
  "amount": 25000,
  "recipientBankDetails": {
    "accountNumber": "0123456789",
    "bankCode": "058"
  }
}

// 2. Payment assistant reviews and processes
PATCH /api/payment-requests/:id/process-payment
{
  "method": "bank_transfer",
  "provider": "safehaven"
}

// 3. Backend workflow
async processPayment(paymentRequestId: string) {
  // a. Get payment request
  const paymentRequest = await this.getPaymentRequest(paymentRequestId);

  // b. Verify recipient account
  const verification = await this.safeHavenService.transfers().nameEnquiry({
    account_number: paymentRequest.recipientBankDetails.accountNumber,
    bank_code: paymentRequest.recipientBankDetails.bankCode
  });

  console.log(`Verified: ${verification.account_name}`);

  // c. Initiate transfer
  const transfer = await this.safeHavenService.transfers().transfer({
    account_number: paymentRequest.recipientBankDetails.accountNumber,
    bank_code: paymentRequest.recipientBankDetails.bankCode,
    amount: paymentRequest.amount * 100, // Convert to kobo
    narration: paymentRequest.title,
    reference: `BP-${paymentRequest._id}`
  });

  // d. Create transaction record
  const transaction = await this.transactionModel.create({
    type: 'payment_request',
    provider: 'safehaven',
    reference: transfer.reference,
    providerTransactionId: transfer.id,
    amount: paymentRequest.amount,
    status: transfer.status === 'Successful' ? 'completed' : 'pending',
    paymentRequest: paymentRequest._id,
    metadata: {
      recipientName: verification.account_name,
      bankName: verification.bank_name
    }
  });

  // e. Update payment request
  await this.paymentRequestModel.updateOne(
    { _id: paymentRequestId },
    {
      status: 'processed',
      transaction: transaction._id,
      processedAt: new Date()
    }
  );

  // f. Send notifications
  await this.emailService.sendPaymentConfirmation(
    paymentRequest.createdBy,
    transaction
  );

  return {
    success: true,
    transaction,
    message: 'Payment processed successfully'
  };
}
```

---

## Error Handling

### SafeHaven Error Codes

| Status | Meaning          | BridgePay Action                  |
| ------ | ---------------- | --------------------------------- |
| 400    | Bad Request      | Return validation error to user   |
| 401    | Unauthorized     | Refresh access token              |
| 402    | Payment Required | Log and notify insufficient funds |
| 403    | Forbidden        | Check API permissions             |
| 404    | Not Found        | Return "resource not found" error |
| 409    | Conflict         | Handle duplicate transaction      |
| 429    | Rate Limited     | Implement retry with backoff      |
| 500+   | Server Error     | Retry with exponential backoff    |

**Implementation**:

```typescript
// In TransfersResource.handleError()
protected handleError(error: any, context: Record<string, any>): never {
  const statusCode = error.response?.status;

  switch (statusCode) {
    case 400:
      throw new BadRequestException('Invalid request parameters');
    case 401:
      throw new UnauthorizedException('Authentication failed');
    case 404:
      throw new NotFoundException('Resource not found');
    case 429:
      throw new TooManyRequestsException('Rate limit exceeded');
    default:
      throw new InternalServerErrorException('Provider error');
  }
}
```

---

## Webhook Integration

### Handling Transfer Status Updates

```typescript
// Webhook endpoint
@Post('webhooks/safehaven')
async handleWebhook(@Body() payload: any, @Headers('signature') signature: string) {
  // 1. Verify webhook signature
  const isValid = this.verifyWebhookSignature(payload, signature);
  if (!isValid) {
    throw new UnauthorizedException('Invalid webhook signature');
  }

  // 2. Process webhook event
  switch (payload.event) {
    case 'transfer.success':
      await this.handleTransferSuccess(payload.data);
      break;
    case 'transfer.failed':
      await this.handleTransferFailed(payload.data);
      break;
  }

  return { status: 'received' };
}

// Update transaction status
async handleTransferSuccess(data: any) {
  await this.transactionModel.updateOne(
    { providerTransactionId: data.id },
    {
      status: 'completed',
      completedAt: new Date(),
      metadata: {
        ...metadata,
        finalStatus: data.status
      }
    }
  );

  // Notify user
  await this.notifyTransferSuccess(data);
}
```

---

## Testing

### Unit Tests

```typescript
// Mock SafeHaven service
const mockSafeHavenService = {
  transfers: () => ({
    getBanks: jest.fn().mockResolvedValue([{ code: '058', name: 'GTBank' }]),
    nameEnquiry: jest.fn().mockResolvedValue({
      account_name: 'JOHN DOE',
      account_number: '0123456789',
      bank_code: '058',
    }),
    transfer: jest.fn().mockResolvedValue({
      id: 'sh_123',
      reference: 'BP-TXN-123',
      status: 'Successful',
      amount: 500000,
    }),
  }),
};
```

### Integration Tests

```typescript
it('should process payment request via SafeHaven', async () => {
  // Create payment request
  const paymentRequest = await createPaymentRequest({
    amount: 5000,
    recipientBankDetails: {
      accountNumber: '0123456789',
      bankCode: '058',
    },
  });

  // Process payment
  const result = await paymentRequestsService.processPayment(
    paymentRequest._id,
    { method: 'bank_transfer', provider: 'safehaven' },
  );

  // Assertions
  expect(result.success).toBe(true);
  expect(result.transaction.provider).toBe('safehaven');
  expect(result.transaction.status).toBe('pending');
});
```

---

## Security Considerations

1. **Private Key Storage**

   - Store in environment variables
   - Never commit to version control
   - Use proper key rotation

2. **Webhook Verification**

   - Always verify webhook signatures
   - Use HTTPS endpoints only
   - Implement replay attack prevention

3. **API Key Management**

   - Use different keys for sandbox/production
   - Implement key rotation
   - Monitor for unauthorized access

4. **Amount Validation**
   - Always validate amounts before transfer
   - Use BigInt for precision
   - Check against wallet balance

---

## Performance Optimizations

1. **Token Caching**

   ```typescript
   // Cache access tokens to avoid repeated OAuth calls
   private accessToken: string | null = null;
   private tokenExpiry: number | null = null;
   ```

2. **Connection Pooling**

   ```typescript
   // Reuse axios instance
   private readonly axiosInstance: AxiosInstance;
   ```

3. **Async Operations**
   ```typescript
   // Don't wait for non-critical operations
   this.emailService.send(...).catch(err => logger.error(err));
   ```

---

## Monitoring & Logging

### Key Metrics to Track

1. **Transfer Success Rate**

   ```typescript
   const successRate = (successfulTransfers / totalTransfers) * 100;
   ```

2. **Average Response Time**

   ```typescript
   const avgResponseTime = totalResponseTime / requestCount;
   ```

3. **Failed Transfers**
   ```typescript
   logger.error('Transfer failed', {
     reference,
     error: error.message,
     provider: 'safehaven',
   });
   ```

---

## Summary

SafeHaven in BridgePay provides:

- ✅ Bank transfer capabilities
- ✅ Account verification
- ✅ Real-time status updates
- ✅ Comprehensive error handling
- ✅ Webhook notifications
- ✅ Production-ready architecture

The implementation follows best practices with proper separation of concerns, error handling, and scalability considerations.
