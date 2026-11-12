#!/usr/bin/env node
/**
 * Script to add test funds to a user account
 * Usage: node scripts/add-test-funds.js [amount] [currency]
 * Example: node scripts/add-test-funds.js 10000 NGN
 * Example: node scripts/add-test-funds.js 100 USD
 */

require('dotenv').config();
const mongoose = require('mongoose');

// Get command line arguments
const amount = parseFloat(process.argv[2]) || 10000;
const currencyCode = (process.argv[3] || 'NGN').toUpperCase();

async function addFunds() {
  try {
    console.log('🔄 Connecting to database...');
    await mongoose.connect(process.env.MONGO_URL);
    const db = mongoose.connection.db;

    // Get user by email from environment or use default test user
    const userEmail = process.env.TEST_USER_EMAIL || 'adebayofaith0@gmail.com';
    const user = await db.collection('users').findOne({ email: userEmail });

    if (!user) {
      console.error('❌ User not found:', userEmail);
      process.exit(1);
    }

    console.log('✅ Found user:', user.firstname, user.lastname);

    // Get currency
    const currencyMap = {
      NGN: 1,
      USD: 2,
    };

    const currencyId = currencyMap[currencyCode];
    if (!currencyId) {
      console.error('❌ Unsupported currency:', currencyCode);
      console.log('Supported currencies: NGN, USD');
      process.exit(1);
    }

    // Get the latest transaction to calculate new balance
    const latestTransaction = await db
      .collection('transactions')
      .find({ user: user._id })
      .sort({ created_at: -1 })
      .limit(1)
      .toArray();

    const currentBalance =
      latestTransaction.length > 0 ? latestTransaction[0].balance || 0 : 0;
    const newBalance = currentBalance + amount;

    // Get or create wallet for the currency
    let wallet = await db.collection('wallets').findOne({
      user_id: user._id.toString(),
      currency_id: currencyId.toString(),
    });

    if (!wallet) {
      console.log('⚠️  Wallet not found, creating new wallet...');
      const walletResult = await db.collection('wallets').insertOne({
        user_id: user._id.toString(),
        currency_id: currencyId.toString(),
        balance: 0,
        created_at: new Date(),
        updated_at: new Date(),
      });
      wallet = await db
        .collection('wallets')
        .findOne({ _id: walletResult.insertedId });
    }

    const previousWalletBalance = wallet.balance || 0;
    const newWalletBalance = previousWalletBalance + amount;

    // Wallet balance model (WALLET_BALANCE_MODEL.md): money is added to
    // master_balance (a stand-in for SafeHaven, so only with SafeHaven
    // mocked) and the available balance is recomputed from the components.
    // With real SafeHaven, fund the sub-account itself and let a sync copy it.
    if (process.env.SAFEHAVEN_MOCK_ENABLED !== 'true' || process.env.NODE_ENV === 'production') {
      console.error('❌ Refusing: test funds only with SAFEHAVEN_MOCK_ENABLED=true outside production');
      process.exit(1);
    }
    if (!wallet.ledger_initialised_at) {
      console.error('❌ This wallet is not on the ledger model yet: load the dashboard once (its first sync fills it in), then retry');
      process.exit(1);
    }
    const n = (f) => ({ $ifNull: [`$${f}`, 0] });
    await db.collection('wallets').updateOne({ _id: wallet._id }, [
      {
        $set: {
          master_balance: { $add: [n('master_balance'), Math.round(amount * 100)] },
          master_version: { $add: [n('master_version'), 1] },
          updated_at: new Date(),
        },
      },
      {
        $set: {
          balance: {
            $subtract: [
              n('master_balance'),
              { $add: [n('saved_kobo'), n('held_kobo'), n('owed_kobo')] },
            ],
          },
        },
      },
    ]);

    console.log(
      '✅ Wallet balance updated:',
      previousWalletBalance,
      '→',
      newWalletBalance,
    );

    // Create a transfer record for the credit (showing who sent the money)
    const transferRecord = await db.collection('transfers').insertOne({
      accountName: 'BridgePay Admin',
      accountNumber: '0000000000',
      bank: 'Test Bank',
      bankCode: 'TEST',
      reference: 'TEST-TRANSFER-' + Date.now(),
      amount: amount,
      currency: currencyCode,
      status: 'Completed',
      narration: `Test funds added for development (${currencyCode})`,
      created_at: new Date(),
      updated_at: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const now = new Date();

    // Create a CREDIT transaction
    const transaction = await db.collection('transactions').insertOne({
      user: user._id,
      amount: amount,
      currency: currencyId,
      reference: 'TEST-CREDIT-' + Date.now(),
      type: 'card-topup',
      mode: 'CREDIT',
      status: 'Completed',
      description: `Test funds added for development (${currencyCode})`,
      balance: newBalance,
      fee: 0,
      transfer: transferRecord.insertedId,
      meta: {
        source: 'Test Account Funding',
        creditor: 'BridgePay Admin',
        method: 'Direct Credit',
      },
      created_at: now,
      updated_at: now,
      createdAt: now,
      updatedAt: now,
    });

    console.log('');
    console.log('✅ Successfully added funds!');
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log(
      '💰 Amount:              ',
      currencyCode === 'NGN'
        ? `₦${amount.toLocaleString()}`
        : `$${amount.toLocaleString()}`,
    );
    console.log('💳 User:                ', user.firstname, user.lastname);
    console.log('📧 Email:               ', user.email);
    console.log(
      '📊 Previous Wallet:     ',
      currencyCode === 'NGN'
        ? `₦${previousWalletBalance.toLocaleString()}`
        : `$${previousWalletBalance.toLocaleString()}`,
    );
    console.log(
      '📈 New Wallet Balance:  ',
      currencyCode === 'NGN'
        ? `₦${newWalletBalance.toLocaleString()}`
        : `$${newWalletBalance.toLocaleString()}`,
    );
    console.log(
      '📜 Transaction Balance: ',
      currencyCode === 'NGN'
        ? `₦${newBalance.toLocaleString()}`
        : `$${newBalance.toLocaleString()}`,
    );
    console.log('🔖 Transaction ID:      ', transaction.insertedId);
    console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
    console.log('');

    await mongoose.connection.close();
    process.exit(0);
  } catch (error) {
    console.error('❌ Error:', error.message);
    process.exit(1);
  }
}

addFunds();
