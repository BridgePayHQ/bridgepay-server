require('dotenv').config();
const mongoose = require('mongoose');
const { ulid } = require('ulid');

async function createTestAccount() {
  try {
    await mongoose.connect(process.env.MONGO_URL);
    console.log('Connected to MongoDB');

    const userId = '685aa08cfd89b276e523ef91';

    // Get user's NGN wallet
    const wallet = await mongoose.connection.db.collection('wallets').findOne({
      user_id: userId,
      currency_id: '1', // NGN
    });

    if (!wallet) {
      console.error('User wallet not found');
      process.exit(1);
    }

    console.log('Found wallet:', wallet._id);

    // Create a test account
    const accountData = {
      user_id: userId,
      wallet_id: wallet._id.toString(),
      reference: ulid(),
      provider: 'safeheaven',
      number: '0123456789', // Test account number - replace with real one if needed
      name: 'Test Account - BridgePay User',
      bank: 'Safe Haven MFB',
      created_at: new Date(),
      updated_at: new Date(),
    };

    const result = await mongoose.connection.db
      .collection('accounts')
      .insertOne(accountData);
    console.log('Created account:', result.insertedId);

    // Link account to wallet
    await mongoose.connection.db
      .collection('wallets')
      .updateOne(
        { _id: wallet._id },
        { $set: { account_id: result.insertedId.toString() } },
      );

    console.log('Linked account to wallet');
    console.log('\n=== Account Created Successfully ===');
    console.log('Account Number:', accountData.number);
    console.log('Account Name:', accountData.name);
    console.log('Reference:', accountData.reference);
    console.log('\nYou can now make transfers!');

    await mongoose.connection.close();
    process.exit(0);
  } catch (error) {
    console.error('Error:', error);
    await mongoose.connection.close();
    process.exit(1);
  }
}

createTestAccount();
