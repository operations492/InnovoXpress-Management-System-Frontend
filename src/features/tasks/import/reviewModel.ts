/**
 * The Review step's rows and the one rule that says what each row is.
 * Framework-free so the status logic reads in one place.
 */
import { duplicateExternalIds, validateRow } from './parseSheet';
import type { ImportRow, Pin } from './parseSheet';

/**
 * `unknown`: the row was in a request that died after the server may already
 * have saved it (connection problem, 5xx), or the server's answer never
 * mentioned it. It is never re-sent automatically — only Resend, the
 * operator's own choice after checking the orders table, makes it `not-sent`.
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
  /** undefined = still looking up; null = the lookup found nothing. */
  pin: Pin | null | undefined;
  removed: boolean;
  outcome: Outcome | null;
}

export type RowStatus =
  | { kind: 'removed' }
  | { kind: 'created'; orderNo: string }
  | { kind: 'failed'; message: string }
  | { kind: 'not-sent'; message: string }
  | { kind: 'unknown'; message: string }
  | { kind: 'looking' }
  | { kind: 'error'; messages: string[] }
  | { kind: 'no-pin' }
  | { kind: 'ready' };

export const DUPLICATE_ID_MESSAGE = 'External ID appears more than once in this file';
export const UNKNOWN_MESSAGE = 'May have been created — check the orders table before resending';
export const RESEND_MESSAGE = 'Will be sent again — you chose Resend';

/**
 * Status for every row, keyed by `row.key`. Duplicates are worked out over the
 * rows still in play, so removing one of a pair clears the other.
 */
export function rowStatuses(rows: ReviewRow[]): Map<number, RowStatus> {
  const live = rows.filter((r) => !r.removed);
  const dupIdx = duplicateExternalIds(live.map((r) => r.row));
  const dupKeys = new Set<number>([...dupIdx].map((i) => live[i]!.key));

  const out = new Map<number, RowStatus>();
  for (const r of rows) {
    if (r.removed) out.set(r.key, { kind: 'removed' });
    else if (r.outcome?.kind === 'created') out.set(r.key, { kind: 'created', orderNo: r.outcome.orderNo });
    else if (r.outcome?.kind === 'unknown') out.set(r.key, { kind: 'unknown', message: UNKNOWN_MESSAGE });
    else if (r.pin === undefined) out.set(r.key, { kind: 'looking' });
    else {
      const messages = [...validateRow(r.row, r.pin), ...(dupKeys.has(r.key) ? [DUPLICATE_ID_MESSAGE] : [])];
      if (messages.length) out.set(r.key, { kind: 'error', messages });
      else if (r.outcome?.kind === 'failed') out.set(r.key, { kind: 'failed', message: r.outcome.message });
      else if (r.outcome?.kind === 'not-sent') out.set(r.key, { kind: 'not-sent', message: r.outcome.message });
      else out.set(r.key, { kind: r.pin === null ? 'no-pin' : 'ready' });
    }
  }
  return out;
}

/**
 * Rows that may be sent now: not removed, not already created, and with nothing
 * wrong locally. `unknown` rows are never in here — they may already exist.
 */
export function sendableRows(rows: ReviewRow[], statuses: Map<number, RowStatus>): ReviewRow[] {
  return rows.filter((r) => {
    const s = statuses.get(r.key)?.kind;
    return s === 'ready' || s === 'no-pin' || s === 'failed' || s === 'not-sent';
  });
}

/** Resend: the operator checked the orders table, so an `unknown` row may be sent again. */
export function markForResend(rows: ReviewRow[], key: number): ReviewRow[] {
  return rows.map((r) =>
    r.key === key && r.outcome?.kind === 'unknown'
      ? { ...r, outcome: { kind: 'not-sent', message: RESEND_MESSAGE } }
      : r,
  );
}

export interface ReviewCounts {
  ready: number;
  noPin: number;
  errors: number;
  looking: number;
  removed: number;
  created: number;
  failed: number;
  unknown: number;
}

export function countStatuses(statuses: Map<number, RowStatus>): ReviewCounts {
  const c: ReviewCounts = { ready: 0, noPin: 0, errors: 0, looking: 0, removed: 0, created: 0, failed: 0, unknown: 0 };
  for (const s of statuses.values()) {
    if (s.kind === 'ready') c.ready++;
    else if (s.kind === 'no-pin') c.noPin++;
    else if (s.kind === 'error') c.errors++;
    else if (s.kind === 'looking') c.looking++;
    else if (s.kind === 'removed') c.removed++;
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
