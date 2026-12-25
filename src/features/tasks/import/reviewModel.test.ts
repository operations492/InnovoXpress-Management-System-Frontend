import { describe, it, expect } from 'vitest';
import type { ImportRow, Pin } from './parseSheet';
import { CITY_NOT_FOUND_MESSAGE, UNKNOWN_MESSAGE, countStatuses, rowStatuses, sendableRows, withAnswer } from './reviewModel';
import type { Outcome, ReviewRow } from './reviewModel';
import { resolveRowTimes } from './importTimes';

const PIN: Pin = { line1: '1 King St W', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43.6, lng: -79.4 };

const reviewRow = (key: number, outcome: Outcome | null): ReviewRow => {
  const row: ImportRow = { sourceRow: key + 2, values: { receiverName: `Receiver ${key}`, address: '1 King St W' } };
  return { key, row, times: resolveRowTimes(row.values, '2026-12-18'), pin: PIN, removed: false, outcome };
};

describe('times and service level from the file', () => {
  it('a time that cannot be read, or an unknown level, stops only its own row', () => {
    const late = reviewRow(0, null);
    const values = { ...late.row.values, deliverBefore: 'soon', serviceLevel: 'Rocket' };
    const bad: ReviewRow = { ...late, row: { ...late.row, values }, times: resolveRowTimes(values, '2026-12-18') };
    const rows = [bad, reviewRow(1, null)];
    const statuses = rowStatuses(rows, [{ id: 'sl-1', name: 'Standard' }]);

    const s = statuses.get(0);
    expect(s?.kind === 'error' && s.messages).toHaveLength(2);
    expect(sendableRows(rows, statuses).map((r) => r.key)).toEqual([1]);
  });
});

describe('unknown outcome (the request died after the server may have saved the row)', () => {
  it('says that sending it again is safe, and may simply be sent again', () => {
    const rows = [
      reviewRow(0, { kind: 'unknown' }),
      reviewRow(1, { kind: 'not-sent', message: 'Not sent — connection problem' }),
      reviewRow(2, { kind: 'failed', code: 'X', message: 'nope' }),
      reviewRow(3, null),
    ];
    const statuses = rowStatuses(rows);

    expect(statuses.get(0)).toEqual({ kind: 'unknown', message: UNKNOWN_MESSAGE });
    expect(sendableRows(rows, statuses).map((r) => r.key)).toEqual([0, 1, 2, 3]);
    expect(countStatuses(statuses)).toMatchObject({ unknown: 1, failed: 2, ready: 1 });
  });

  it('stays unknown even when the row would otherwise fail local checks', () => {
    const bad: ReviewRow = { ...reviewRow(0, { kind: 'unknown' }), row: { sourceRow: 2, values: {} } };
    const statuses = rowStatuses([bad]);
    expect(statuses.get(0)?.kind).toBe('unknown');
    expect(sendableRows([bad], statuses).map((r) => r.key)).toEqual([0]);
  });

  it('a created row is never sent again', () => {
    const rows = [reviewRow(0, { kind: 'created', id: 'c1', orderNo: 'ABC-20261222-0001' })];
    expect(sendableRows(rows, rowStatuses(rows))).toEqual([]);
  });
});

describe('address lookups', () => {
  const OK: ImportRow['values'] = { receiverName: 'A', address: '1 Road', city: 'Toronto' };
  const pending = (key: number, values: ImportRow['values'], outcome: Outcome | null = null): ReviewRow => ({
    ...reviewRow(key, outcome),
    row: { sourceRow: key + 2, values },
    pin: undefined,
  });

  it('one still running does not hold the row back, unless the city must come from it', () => {
    const rows = [pending(0, OK), pending(1, { ...OK, city: undefined })];
    const statuses = rowStatuses(rows);
    expect(statuses.get(0)).toEqual({ kind: 'looking', needsCity: false });
    expect(statuses.get(1)).toEqual({ kind: 'looking', needsCity: true });
    expect(sendableRows(rows, statuses).map((r) => r.key)).toEqual([0]);
    expect(countStatuses(statuses)).toMatchObject({ looking: 2, needCity: 1 });
  });

  it('a bad value and a refusal by the server show while the lookup still runs', () => {
    const rows = [
      pending(0, { ...OK, weightLb: 'abc' }),
      pending(1, OK, { kind: 'failed', code: 'X', message: 'nope' }),
    ];
    const statuses = rowStatuses(rows);
    expect(statuses.get(0)?.kind).toBe('error');
    expect(statuses.get(1)).toEqual({ kind: 'failed', message: 'nope' });
    expect(sendableRows(rows, statuses).map((r) => r.key)).toEqual([1]);
  });

  it('"lookup failed" is not "no match", and neither stops the order', () => {
    const rows = [withAnswer(pending(0, OK), 'failed'), withAnswer(pending(1, OK), null)];
    const statuses = rowStatuses(rows);
    expect([statuses.get(0)?.kind, statuses.get(1)?.kind]).toEqual(['lookup-failed', 'no-pin']);
    expect(sendableRows(rows, statuses)).toHaveLength(2);
    expect(countStatuses(statuses)).toMatchObject({ lookupFailed: 1, noPin: 1, failed: 0 });
  });

  it('a row without a city says whether the address was not found or never answered', () => {
    const noCity = { ...OK, city: undefined };
    const rows = [withAnswer(pending(0, noCity), 'failed'), withAnswer(pending(1, noCity), null)];
    const statuses = rowStatuses(rows);
    expect(statuses.get(0)).toEqual({ kind: 'error', messages: [CITY_NOT_FOUND_MESSAGE] });
    expect(statuses.get(1)).toEqual({ kind: 'error', messages: ['City is missing'] });
  });

  it('a pin set by hand wins over a late answer', () => {
    const byHand = { ...pending(0, OK), pin: PIN };
    expect(withAnswer(byHand, null)).toBe(byHand);
    expect(withAnswer(byHand, { ...PIN, lat: 1 })).toBe(byHand);
    expect(withAnswer(byHand, 'failed')).toBe(byHand);
  });
});
