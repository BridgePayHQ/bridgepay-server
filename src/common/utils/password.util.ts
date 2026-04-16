import * as bcrypt from 'bcrypt';
import { Logger } from '@nestjs/common';

const logger = new Logger('PasswordUtil');

const SALT_ROUNDS = 10;

export const hashPassword = async (password: string): Promise<string> => {
  const salt = await bcrypt.genSalt(SALT_ROUNDS);
  return bcrypt.hash(password, salt);
};

export const comparePassword = async (
  plainPassword: string,
  hashedPassword: string,
): Promise<boolean> => {
  try {
    if (!plainPassword || !hashedPassword) {
      logger.error('Password or hash is missing');
      return false;
    }
    return bcrypt.compare(plainPassword, hashedPassword);
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error(`Password comparison error: ${err.message}`, err.stack);
    return false;
  }
};

export const compareTransactionPin = async (
  pin: string,
  hashedPin: string,
): Promise<boolean> => {
  try {
    if (!pin || !hashedPin) {
      logger.error('PIN or hash is missing');
      return false;
    }
    return bcrypt.compare(pin, hashedPin);
  } catch (error: unknown) {
    const err = error instanceof Error ? error : new Error(String(error));
    logger.error(`PIN comparison error: ${err.message}`, err.stack);
    return false;
  }
};
