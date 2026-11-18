import { HttpStatus, Logger } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import type { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCK_BASE_MS = 15 * 60 * 1_000;
export const PIN_LOCK_MAX_MS = 24 * 60 * 60 * 1_000;

export interface PinAttemptFields {
  transaction_pin_attempts?: number;
  transaction_pin_locked_until?: Date | null;
  transaction_pin_lock_count?: number;
}

/** Update that forgets all failures, after a correct PIN or an emailed reset. */
export const CLEAR_PIN_ATTEMPTS = {
  $set: { transaction_pin_attempts: 0, transaction_pin_lock_count: 0 },
  $unset: { transaction_pin_locked_until: 1 },
};

/** Users and assistants are stored separately but share these fields. */
 
type PinAccountModel = Model<any>;

const logger = new Logger('TransactionPinAttempts');

/** 15 minutes for the first lock, doubling each time, up to 24 hours. */
export function pinLockDurationMs(previousLocks: number): number {
  return Math.min(PIN_LOCK_BASE_MS * 2 ** previousLocks, PIN_LOCK_MAX_MS);
}

function describeWait(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.ceil(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
}

// Never 401: the apps answer a 401 by refreshing the session and resending the
// request, which would spend a second attempt on the same PIN.
function lockedError(remainingMs: number): CustomException {
  return new CustomException(
    `PIN locked after too many wrong attempts. Try again in ${describeWait(remainingMs)}.`,
    HttpStatus.TOO_MANY_REQUESTS,
    ErrorCodes.PIN_LOCKED,
    { retry_after_seconds: Math.ceil(remainingMs / 1_000) },
  );
}

async function lockAccount(
  model: PinAccountModel,
  accountId: unknown,
  previousLocks: number,
): Promise<CustomException> {
  const durationMs = pinLockDurationMs(previousLocks);
  // The attempts filter means simultaneous requests apply only one lock.
  await model.updateOne(
    {
      _id: accountId,
      transaction_pin_attempts: { $gte: MAX_PIN_ATTEMPTS },
    },
    {
      $set: {
        transaction_pin_attempts: 0,
        transaction_pin_locked_until: new Date(Date.now() + durationMs),
      },
      $inc: { transaction_pin_lock_count: 1 },
    },
  );
  logger.warn(`Transaction PIN locked for account ${String(accountId)}`);
  return lockedError(durationMs);
}

/**
 * Checks a transaction PIN and enforces the attempt limit shared by every
 * feature that accepts one. Each attempt is reserved before the comparison so
 * parallel requests cannot get extra guesses. Throws when the PIN is wrong or
 * the account is locked.
 */
export async function verifyTransactionPin(
  model: PinAccountModel,
  accountId: unknown,
  pinHash: string,
  pin: string,
): Promise<void> {
  const reserved = await model
    .findOneAndUpdate(
      {
        _id: accountId,
        // $not also matches accounts created before these fields existed.
        transaction_pin_attempts: { $not: { $gte: MAX_PIN_ATTEMPTS } },
        transaction_pin_locked_until: { $not: { $gt: new Date() } },
      },
      { $inc: { transaction_pin_attempts: 1 } },
      {
        new: true,
        projection: { transaction_pin_attempts: 1, transaction_pin_lock_count: 1 },
      },
    )
    .lean<PinAttemptFields>();

  if (!reserved) {
    const account = await model
      .findById(accountId)
      .select(
        '+transaction_pin_attempts +transaction_pin_locked_until +transaction_pin_lock_count',
      )
      .lean<PinAttemptFields>();
    const remainingMs = (account?.transaction_pin_locked_until?.getTime() ?? 0) - Date.now();
    if (remainingMs > 0) throw lockedError(remainingMs);
    // All attempts are used but no lock was written (a parallel request is
    // finishing, or one crashed), so lock now rather than stay stuck.
    throw await lockAccount(model, accountId, account?.transaction_pin_lock_count ?? 0);
  }

  if (await bcrypt.compare(pin, pinHash)) {
    await model.updateOne(
      { _id: accountId },
      CLEAR_PIN_ATTEMPTS,
    );
    return;
  }

  const attemptsLeft = MAX_PIN_ATTEMPTS - (reserved.transaction_pin_attempts ?? MAX_PIN_ATTEMPTS);
  if (attemptsLeft <= 0) {
    throw await lockAccount(model, accountId, reserved.transaction_pin_lock_count ?? 0);
  }
  throw new CustomException(
    `Incorrect transaction PIN. ${attemptsLeft} ${attemptsLeft === 1 ? 'attempt' : 'attempts'} left.`,
    HttpStatus.FORBIDDEN,
    ErrorCodes.INVALID_CREDENTIALS,
  );
}
