require('dotenv').config();
const mongoose = require('mongoose');

async function main() {
  try {
    await mongoose.connect(process.env.MONGO_URL);
    const db = mongoose.connection.db;

    const userEmail =
      process.env.TEST_USER_EMAIL || 'tilewaolatoye17@gmail.com';
    const user = await db.collection('users').findOne({ email: userEmail });
    if (!user) {
      console.error('User not found:', userEmail);
      process.exit(1);
    }
    console.log('User:', user._id, user.firstname, user.lastname);

    console.log('\n--- Recent Transactions ---');
    const transactions = await db
      .collection('transactions')
      .find({ user_id: user._id.toString() })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray();

    transactions.forEach((t) => {
      console.log(
        `ID: ${t._id}, Ref: ${t.reference}, Amount: ${t.amount / 100}, Mode: ${t.mode}, Status: ${t.status}, Type: ${t.type}, Created: ${t.createdAt}`,
      );
    });

    console.log('\n--- Recent Notifications ---');
    const notifications = await db
      .collection('notifications')
      .find({ receiver_id: user._id.toString() })
      .sort({ createdAt: -1 })
      .limit(10)
      .toArray();

    notifications.forEach((n) => {
      console.log(
        `ID: ${n._id}, Title: ${n.title}, Message: ${n.message}, Activity: ${n.activity_type}, Created: ${n.createdAt}`,
      );
    });

    await mongoose.connection.close();
    process.exit(0);
  } catch (err) {
    console.error('Error:', err);
    process.exit(1);
  }
}

main();
