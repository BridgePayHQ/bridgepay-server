import { HttpStatus } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Model, Schema, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  MAX_PIN_ATTEMPTS,
  PIN_LOCK_BASE_MS,
  PIN_LOCK_MAX_MS,
  PinAttemptFields,
  pinLockDurationMs,
  verifyTransactionPin,
} from './transaction-pin-attempts';

const PIN = '1234';
const WRONG_PIN = '0000';

describe('verifyTransactionPin', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let accounts: Model<PinAttemptFields>;
  let pinHash: string;
  let accountId: Types.ObjectId;

  const attempt = (pin: string) => verifyTransactionPin(accounts, accountId, pinHash, pin);
  const failure = (pin: string) =>
    attempt(pin).then(
      () => {
        throw new Error('expected the PIN to be refused');
      },
      (err: CustomException) => err,
    );
  const failTimes = async (times: number) => {
    for (let i = 0; i < times; i++) await failure(WRONG_PIN);
  };
  const stored = async () => {
    const account = await accounts
      .findById(accountId)
      .select(
        '+transaction_pin_attempts +transaction_pin_locked_until +transaction_pin_lock_count',
      )
      .lean<PinAttemptFields>();
    return account!;
  };
  const expireLock = () =>
    accounts.updateOne(
      { _id: accountId },
      { transaction_pin_locked_until: new Date(Date.now() - 1_000) },
    );

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongod.getUri()).asPromise();
    accounts = connection.model<PinAttemptFields>(
      'PinAccount',
      new Schema<PinAttemptFields>({
        transaction_pin_attempts: { type: Number, select: false },
        transaction_pin_locked_until: { type: Date, select: false },
        transaction_pin_lock_count: { type: Number, select: false },
      }),
    );
    pinHash = await bcrypt.hash(PIN, 4);
  });

  afterAll(async () => {
    await connection.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    // Inserted directly, so the counter fields are missing like on old accounts.
    accountId = new Types.ObjectId();
    await accounts.collection.insertOne({ _id: accountId });
  });

  it('accepts the right PIN on an account with no counters yet', async () => {
    await expect(attempt(PIN)).resolves.toBeUndefined();
    expect((await stored()).transaction_pin_attempts).toBe(0);
  });

  it('counts down without using a 401, which the apps would resend', async () => {
    const err = await failure(WRONG_PIN);

    expect(err.getStatus()).toBe(HttpStatus.FORBIDDEN);
    expect(err.errorCode).toBe(ErrorCodes.INVALID_CREDENTIALS);
    expect(err.message).toBe('Incorrect transaction PIN. 4 attempts left.');
  });

  it('says "1 attempt" on the last try', async () => {
    await failTimes(MAX_PIN_ATTEMPTS - 2);
    expect((await failure(WRONG_PIN)).message).toBe('Incorrect transaction PIN. 1 attempt left.');
  });

  it('locks on the fifth wrong PIN and then refuses even the right one', async () => {
    await failTimes(MAX_PIN_ATTEMPTS - 1);

    const lock = await failure(WRONG_PIN);
    expect(lock.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(lock.errorCode).toBe(ErrorCodes.PIN_LOCKED);
    expect(lock.message).toBe('PIN locked after too many wrong attempts. Try again in 15 minutes.');

    expect((await failure(PIN)).errorCode).toBe(ErrorCodes.PIN_LOCKED);
  });

  it('allows the right PIN once the lock has passed, and clears the history', async () => {
    await failTimes(MAX_PIN_ATTEMPTS);
    await expireLock();

    await attempt(PIN);

    const account = await stored();
    expect(account.transaction_pin_attempts).toBe(0);
    expect(account.transaction_pin_lock_count).toBe(0);
    expect(account.transaction_pin_locked_until).toBeUndefined();
  });

  it('doubles the lock when guessing continues after one expires', async () => {
    await failTimes(MAX_PIN_ATTEMPTS);
    await expireLock();
    await failTimes(MAX_PIN_ATTEMPTS - 1);

    const lock = await failure(WRONG_PIN);

    expect(lock.message).toContain('30 minutes');
    expect((await stored()).transaction_pin_lock_count).toBe(2);
  });

  it('caps the lock at 24 hours', () => {
    expect(pinLockDurationMs(0)).toBe(PIN_LOCK_BASE_MS);
    expect(pinLockDurationMs(1)).toBe(PIN_LOCK_BASE_MS * 2);
    expect(pinLockDurationMs(50)).toBe(PIN_LOCK_MAX_MS);
  });

  it('forgets earlier mistakes after a correct PIN', async () => {
    await failTimes(MAX_PIN_ATTEMPTS - 1);
    await attempt(PIN);

    expect((await failure(WRONG_PIN)).message).toContain('4 attempts left');
  });

  it('gives parallel requests no extra guesses', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, () => failure(WRONG_PIN)),
    );

    const wrong = results.filter((err) => err.errorCode === ErrorCodes.INVALID_CREDENTIALS);
    expect(wrong.length).toBeLessThan(MAX_PIN_ATTEMPTS);
    expect((await failure(PIN)).errorCode).toBe(ErrorCodes.PIN_LOCKED);
    expect((await stored()).transaction_pin_lock_count).toBe(1);
  });

  it('recovers if a crash left all attempts used without a lock', async () => {
    await accounts.updateOne(
      { _id: accountId },
      { transaction_pin_attempts: MAX_PIN_ATTEMPTS },
    );

    expect((await failure(PIN)).errorCode).toBe(ErrorCodes.PIN_LOCKED);
    await expireLock();
    await expect(attempt(PIN)).resolves.toBeUndefined();
  });
});
