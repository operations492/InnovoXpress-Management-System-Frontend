/**
 * The Review step's rows and the one rule that says what each row is.
 * Framework-free so the status logic reads in one place.
 */
import { duplicateExternalIds, validateRow } from './parseSheet';
import type { ImportRow, Pin, ServiceLevelRef } from './parseSheet';
import type { RowTimes } from './importTimes';
import type { PinAnswer } from './pinLookup';

/**
 * `unknown`: the row was in a request that died after the server may already
 * have saved it (connection problem, 5xx), or the server's answer never
 * mentioned it. It may simply be sent again: the row's key brings back the
 * order it already made. It stays `unknown` until the server does answer.
 */
export type Outcome =
  | { kind: 'created'; id: string; orderNo: string }
  | { kind: 'failed'; code: string; message: string }
  | { kind: 'not-sent'; message: string }
  | { kind: 'unknown' };

export interface ReviewRow {
  /** Stable within one Review run: the row's index in `extractRows`' answer. */
  key: number;
  row: ImportRow;
  /** Worked out once per Review run: the file's date cannot change while Review is open. */
  times: RowTimes;
  /** undefined = still looking up; null = no pin (nothing matched, or see `lookupFailed`). */
  pin: Pin | null | undefined;
  /** The lookup never got an answer, which is not the same as "no match". Retry can still find it. */
  lookupFailed?: boolean;
  removed: boolean;
  outcome: Outcome | null;
}

export type RowStatus =
  | { kind: 'removed' }
  | { kind: 'created'; orderNo: string }
  | { kind: 'failed'; message: string }
  | { kind: 'not-sent'; message: string }
  | { kind: 'unknown'; message: string }
  /** `needsCity`: the file gives no city, so the order cannot be created until the lookup does. */
  | { kind: 'looking'; needsCity: boolean }
  | { kind: 'error'; messages: string[] }
  | { kind: 'lookup-failed' }
  | { kind: 'no-pin' }
  | { kind: 'ready' };

export const DUPLICATE_ID_MESSAGE =
  "External ID appears more than once in this file. If that column is not one number per order, set it to Don't import";
export const UNKNOWN_MESSAGE = 'No answer from the server — it may already be saved. Retry is safe: no order is created twice';
export const CITY_NOT_FOUND_MESSAGE = 'City is missing and the address lookup failed. Press Retry lookups';

/** A lookup's answer for a row. A pin fixed by hand meanwhile wins over a late lookup. */
export function withAnswer(r: ReviewRow, answer: PinAnswer): ReviewRow {
  if (r.pin !== undefined) return r;
  return answer === 'failed' ? { ...r, pin: null, lookupFailed: true } : { ...r, pin: answer };
}

/**
 * Status for every row, keyed by `row.key`. Duplicates are worked out over the
 * rows still in play, so removing one of a pair clears the other.
 */
export function rowStatuses(rows: ReviewRow[], levels: ServiceLevelRef[] = []): Map<number, RowStatus> {
  const live = rows.filter((r) => !r.removed);
  const dupIdx = duplicateExternalIds(live.map((r) => r.row));
  const dupKeys = new Set<number>([...dupIdx].map((i) => live[i]!.key));

  const out = new Map<number, RowStatus>();
  for (const r of rows) {
    if (r.removed) out.set(r.key, { kind: 'removed' });
    else if (r.outcome?.kind === 'created') out.set(r.key, { kind: 'created', orderNo: r.outcome.orderNo });
    else if (r.outcome?.kind === 'unknown') out.set(r.key, { kind: 'unknown', message: UNKNOWN_MESSAGE });
    else {
      const messages = [
        ...validateRow(r.row, r.lookupFailed ? undefined : r.pin, levels),
        ...(r.lookupFailed && !r.row.values.city ? [CITY_NOT_FOUND_MESSAGE] : []),
        ...r.times.problems,
        ...(dupKeys.has(r.key) ? [DUPLICATE_ID_MESSAGE] : []),
      ];
      if (messages.length) out.set(r.key, { kind: 'error', messages });
      else if (r.outcome?.kind === 'failed') out.set(r.key, { kind: 'failed', message: r.outcome.message });
      else if (r.outcome?.kind === 'not-sent') out.set(r.key, { kind: 'not-sent', message: r.outcome.message });
      else if (r.pin === undefined) out.set(r.key, { kind: 'looking', needsCity: !r.row.values.city });
      else if (r.lookupFailed) out.set(r.key, { kind: 'lookup-failed' });
      else out.set(r.key, { kind: r.pin === null ? 'no-pin' : 'ready' });
    }
  }
  return out;
}

/**
 * Rows that may be sent now: not removed, not already created, and with nothing
 * wrong locally. An address still being looked up is no reason to wait, unless
 * the row needs its city from it.
 */
export function sendableRows(rows: ReviewRow[], statuses: Map<number, RowStatus>): ReviewRow[] {
  return rows.filter((r) => {
    const s = statuses.get(r.key);
    if (!s) return false;
    if (s.kind === 'looking') return !s.needsCity;
    return s.kind !== 'removed' && s.kind !== 'created' && s.kind !== 'error';
  });
}

export interface ReviewCounts {
  ready: number;
  noPin: number;
  lookupFailed: number;
  errors: number;
  looking: number;
  /** Of those looking, the ones that cannot be created before they are found. */
  needCity: number;
  removed: number;
  created: number;
  failed: number;
  unknown: number;
}

export function countStatuses(statuses: Map<number, RowStatus>): ReviewCounts {
  const c: ReviewCounts = {
    ready: 0,
    noPin: 0,
    lookupFailed: 0,
    errors: 0,
    looking: 0,
    needCity: 0,
    removed: 0,
    created: 0,
    failed: 0,
    unknown: 0,
  };
  for (const s of statuses.values()) {
    if (s.kind === 'ready') c.ready++;
    else if (s.kind === 'no-pin') c.noPin++;
    else if (s.kind === 'lookup-failed') c.lookupFailed++;
    else if (s.kind === 'error') c.errors++;
    else if (s.kind === 'looking') {
      c.looking++;
      if (s.needsCity) c.needCity++;
    } else if (s.kind === 'removed') c.removed++;
    else if (s.kind === 'created') c.created++;
    else if (s.kind === 'unknown') c.unknown++;
    else c.failed++;
  }
  return c;
}

export const chunk = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};
