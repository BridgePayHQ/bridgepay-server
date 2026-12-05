/** One day, in milliseconds. */
export const DAY_MS = 24 * 60 * 60 * 1_000;

/** Lagos is UTC+1 all year: no daylight saving. */
export const LAGOS_OFFSET_MS = 60 * 60 * 1_000;

/**
 * How long money in flight may go without a final answer from the bank
 * before a person is asked to look. One figure for every kind of payment,
 * so a transfer, a sweep and a refund are never held to different waits.
 */
export const REVIEW_AFTER_MS = DAY_MS;
