import {
  STATUS_CHECK_BACKOFF_MINUTES,
  nextStatusCheckAt,
} from './merchant-ledger-recovery.service';

describe('nextStatusCheckAt (status-query schedule)', () => {
  const created = new Date('2026-09-29T10:00:00Z');

  it('waits one minute for the first query, counted from creation', () => {
    expect(nextStatusCheckAt(0, null, created)).toEqual(
      new Date('2026-09-29T10:01:00Z'),
    );
  });

  it('escalates 1 → 5 → 15 → 60 minutes between queries', () => {
    const last = new Date('2026-09-29T12:00:00Z');
    expect(nextStatusCheckAt(1, last, created)).toEqual(
      new Date('2026-09-29T12:05:00Z'),
    );
    expect(nextStatusCheckAt(2, last, created)).toEqual(
      new Date('2026-09-29T12:15:00Z'),
    );
    expect(nextStatusCheckAt(3, last, created)).toEqual(
      new Date('2026-09-29T13:00:00Z'),
    );
  });

  it('stays hourly once the schedule is exhausted', () => {
    const last = new Date('2026-09-29T12:00:00Z');
    expect(nextStatusCheckAt(40, last, created)).toEqual(
      new Date('2026-09-29T13:00:00Z'),
    );
    expect(
      STATUS_CHECK_BACKOFF_MINUTES[STATUS_CHECK_BACKOFF_MINUTES.length - 1],
    ).toBe(60);
  });
});
