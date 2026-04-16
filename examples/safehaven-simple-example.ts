/**
 * SIMPLE SAFEHAVEN EXAMPLE
 * This is a minimal example showing how SafeHaven services work
 */

import axios from 'axios';
import * as jwt from 'jsonwebtoken';

// ============================================
// STEP 1: Configuration
// ============================================
const SAFEHAVEN_CONFIG = {
  baseUrl: 'https://api.sandbox.safehavenmfb.com',
  clientId: 'your-client-id',
  privateKey: `-----BEGIN PRIVATE KEY-----
Your private key here
-----END PRIVATE KEY-----`,
};

// ============================================
// STEP 2: Authentication Service
// ============================================
class SafeHavenAuth {
  private accessToken: string | null = null;
  private tokenExpiry: number | null = null;

  /**
   * Generate JWT client assertion for OAuth
   */
  private generateJWT(): string {
    const now = Math.floor(Date.now() / 1000);
    const exp = now + 6 * 60 * 60; // 6 hours

    const payload = {
      iss: 'your-app.com', // Your app identifier
      sub: SAFEHAVEN_CONFIG.clientId, // Client ID
      aud: SAFEHAVEN_CONFIG.baseUrl, // Audience (SafeHaven URL)
      iat: now, // Issued at
      exp: exp, // Expiry
    };

    return jwt.sign(payload, SAFEHAVEN_CONFIG.privateKey, {
      algorithm: 'RS256',
    });
  }

  /**
   * Get access token (request new one if expired)
   */
  async getAccessToken(): Promise<string> {
    // Return cached token if still valid
    const now = Math.floor(Date.now() / 1000);
    if (this.accessToken && this.tokenExpiry && now < this.tokenExpiry) {
      return this.accessToken;
    }

    // Request new token
    const clientAssertion = this.generateJWT();

    const response = await axios.post(
      `${SAFEHAVEN_CONFIG.baseUrl}/oauth2/token`,
      {
        grant_type: 'client_credentials',
        client_id: SAFEHAVEN_CONFIG.clientId,
        client_assertion_type:
          'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
        client_assertion: clientAssertion,
      },
      {
        headers: { 'Content-Type': 'application/json' },
      },
    );

    this.accessToken = response.data.access_token;
    this.tokenExpiry = now + response.data.expires_in;

    console.log('✅ Access token obtained');
    return this.accessToken!;
  }
}

// ============================================
// STEP 3: Transfer Service
// ============================================
class SafeHavenTransferService {
  constructor(private auth: SafeHavenAuth) {}

  /**
   * Get list of all banks
   */
  async getBanks(): Promise<any[]> {
    const token = await this.auth.getAccessToken();

    const response = await axios.get(
      `${SAFEHAVEN_CONFIG.baseUrl}/transfers/banks`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    console.log(`✅ Retrieved ${response.data.data.length} banks`);
    return response.data.data;
  }

  /**
   * Verify account name before transfer
   */
  async verifyAccount(
    accountNumber: string,
    bankCode: string,
  ): Promise<string> {
    const token = await this.auth.getAccessToken();

    const response = await axios.post(
      `${SAFEHAVEN_CONFIG.baseUrl}/transfers/name-enquiry`,
      {
        account_number: accountNumber,
        bank_code: bankCode,
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    const accountName = response.data.data.account_name;
    console.log(`✅ Account verified: ${accountName}`);
    return accountName;
  }

  /**
   * Transfer money to an account
   */
  async transfer(
    accountNumber: string,
    bankCode: string,
    amountInNaira: number,
    narration: string,
  ): Promise<any> {
    const token = await this.auth.getAccessToken();

    // Convert Naira to Kobo (multiply by 100)
    const amountInKobo = amountInNaira * 100;

    const response = await axios.post(
      `${SAFEHAVEN_CONFIG.baseUrl}/transfers`,
      {
        account_number: accountNumber,
        bank_code: bankCode,
        amount: amountInKobo,
        narration: narration,
        reference: `TXN-${Date.now()}`, // Your unique reference
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    console.log(`✅ Transfer initiated: ${response.data.data.reference}`);
    return response.data.data;
  }

  /**
   * Check transfer status
   */
  async checkStatus(transactionId: string): Promise<any> {
    const token = await this.auth.getAccessToken();

    const response = await axios.post(
      `${SAFEHAVEN_CONFIG.baseUrl}/transfers/status`,
      {
        id: transactionId,
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    );

    console.log(`✅ Transfer status: ${response.data.data.status}`);
    return response.data.data;
  }
}

// ============================================
// STEP 4: Usage Example
// ============================================
async function demonstrateTransfer() {
  console.log('\n🚀 Starting SafeHaven Transfer Demo\n');

  // Initialize services
  const auth = new SafeHavenAuth();
  const transferService = new SafeHavenTransferService(auth);

  try {
    // 1. Get list of banks
    console.log('📋 Step 1: Fetching banks...');
    const banks = await transferService.getBanks();
    console.log(`   First bank: ${banks[0].name} (${banks[0].code})\n`);

    // 2. Verify account
    console.log('🔍 Step 2: Verifying account...');
    const accountName = await transferService.verifyAccount(
      '0123456789', // Account number
      '058', // GTBank code
    );
    console.log(`   Account holder: ${accountName}\n`);

    // 3. Initiate transfer
    console.log('💸 Step 3: Initiating transfer...');
    const transferResult = await transferService.transfer(
      '0123456789', // Account number
      '058', // Bank code
      5000, // ₦5,000
      'Payment for services',
    );
    console.log(`   Transaction ID: ${transferResult.id}`);
    console.log(`   Reference: ${transferResult.reference}`);
    console.log(`   Status: ${transferResult.status}\n`);

    // 4. Check status (after some time)
    console.log('⏳ Step 4: Checking transfer status...');
    setTimeout(async () => {
      const status = await transferService.checkStatus(transferResult.id);
      console.log(`   Final status: ${status.status}\n`);
    }, 5000);

    console.log('✅ Demo completed successfully!\n');
  } catch (error) {
    console.error('❌ Error:', error.response?.data || error.message);
  }
}

// Run the demonstration
demonstrateTransfer();

/**
 * EXPECTED OUTPUT:
 * ================
 *
 * 🚀 Starting SafeHaven Transfer Demo
 *
 * 📋 Step 1: Fetching banks...
 * ✅ Access token obtained
 * ✅ Retrieved 24 banks
 *    First bank: Access Bank (044)
 *
 * 🔍 Step 2: Verifying account...
 * ✅ Account verified: JOHN DOE
 *    Account holder: JOHN DOE
 *
 * 💸 Step 3: Initiating transfer...
 * ✅ Transfer initiated: TXN-1699012345678
 *    Transaction ID: sh_1234567890
 *    Reference: TXN-1699012345678
 *    Status: Pending
 *
 * ⏳ Step 4: Checking transfer status...
 * ✅ Transfer status: Successful
 *    Final status: Successful
 *
 * ✅ Demo completed successfully!
 */
