import { describe, it, expect } from 'vitest';
import type { ImportRow, Pin } from './parseSheet';
import { RESEND_MESSAGE, UNKNOWN_MESSAGE, countStatuses, markForResend, rowStatuses, sendableRows } from './reviewModel';
import type { Outcome, ReviewRow } from './reviewModel';

const PIN: Pin = { line1: '1 King St W', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43.6, lng: -79.4 };

const reviewRow = (key: number, outcome: Outcome | null): ReviewRow => {
  const row: ImportRow = { sourceRow: key + 2, values: { receiverName: `Receiver ${key}`, address: '1 King St W' } };
  return { key, row, pin: PIN, removed: false, outcome };
};

describe('unknown outcome (the request died after the server may have saved the row)', () => {
  it('shows the check-the-orders-table message and is never sendable', () => {
    const rows = [
      reviewRow(0, { kind: 'unknown' }),
      reviewRow(1, { kind: 'not-sent', message: 'Not sent — connection problem' }),
      reviewRow(2, { kind: 'failed', code: 'X', message: 'nope' }),
      reviewRow(3, null),
    ];
    const statuses = rowStatuses(rows);

    expect(statuses.get(0)).toEqual({ kind: 'unknown', message: UNKNOWN_MESSAGE });
    expect(sendableRows(rows, statuses).map((r) => r.key)).toEqual([1, 2, 3]);
    expect(countStatuses(statuses)).toMatchObject({ unknown: 1, failed: 2, ready: 1 });
  });

  it('stays unknown even when the row would otherwise fail local checks', () => {
    const bad: ReviewRow = { ...reviewRow(0, { kind: 'unknown' }), row: { sourceRow: 2, values: {} } };
    const statuses = rowStatuses([bad]);
    expect(statuses.get(0)?.kind).toBe('unknown');
    expect(sendableRows([bad], statuses)).toEqual([]);
  });

  it('Resend flips only that unknown row to not-sent, which makes it sendable', () => {
    const rows = [reviewRow(0, { kind: 'unknown' }), reviewRow(1, { kind: 'unknown' })];
    const after = markForResend(rows, 0);

    expect(after[0]!.outcome).toEqual({ kind: 'not-sent', message: RESEND_MESSAGE });
    expect(after[1]!.outcome).toEqual({ kind: 'unknown' });
    const statuses = rowStatuses(after);
    expect(sendableRows(after, statuses).map((r) => r.key)).toEqual([0]);
  });

  it('Resend leaves a row that is not unknown alone', () => {
    const created = reviewRow(0, { kind: 'created', id: 'c1', orderNo: 'ABC-20261222-0001' });
    expect(markForResend([created], 0)[0]).toBe(created);
  });
});
