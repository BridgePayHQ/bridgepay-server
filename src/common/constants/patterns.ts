/**
 * What a valid value looks like, in one place, so the customer app, the
 * business app and the admin are never held to different rules.
 */

/** A NUBAN bank account number. */
export const ACCOUNT_NUMBER_PATTERN = /^\d{10}$/;

/** A BVN or NIN. */
export const IDENTITY_NUMBER_PATTERN = /^\d{11}$/;

/** A calendar month, YYYY-MM. */
export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

/** A calendar date, YYYY-MM-DD. */
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** A CAC registration number: RC or BN, then 5 to 8 digits. */
export const REGISTRATION_NUMBER_PATTERN = /^(RC|BN)\d{5,8}$/i;

/** A business password: 8 characters or more, with a letter and a number. */
export const BUSINESS_PASSWORD_PATTERN = /^(?=.*[A-Za-z])(?=.*\d).{8,}$/;

/** The secret a phone holds for biometric sign-in: 64 hex characters. */
export const BIOMETRIC_SECRET_PATTERN = /^[a-f0-9]{64}$/;
