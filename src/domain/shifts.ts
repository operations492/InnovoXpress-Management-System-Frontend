/**
 * Customer shifts in words and colours, and when one needs somebody to look at it.
 * Framework-free, like the rest of `domain/`.
 */
import type { ShiftDto, ShiftEventKindDto, ShiftOriginDto, ShiftStatusDto } from '@/lib/api';
import { businessDate, zonedParts } from './businessTime';

const MIN = 60_000;
/** Asked, and no answer. */
const NO_ANSWER_MS = 10 * MIN;
/** Allowed to start, and not started. */
const NOT_STARTED_MS = 15 * MIN;
const TOO_LONG_MS = 12 * 60 * MIN;

const pad = (n: number) => String(n).padStart(2, '0');

/** `8:08:05`. Exact, never rounded; hours are not turned into days. */
export function hms(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}

/** Seconds from `8:08:05`, `8:08` (hours and minutes) or `8`. Null when it is none of them. */
export function parseHms(text: string): number | null {
  const m = /^(\d{1,3})(?::([0-5]\d))?(?::([0-5]\d))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** `9:02:13 AM` on the business's clock. */
export function clockSeconds(at: string): string {
  const { hour, minute, second } = zonedParts(at);
  return `${hour % 12 || 12}:${pad(minute)}:${pad(second)} ${hour >= 12 ? 'PM' : 'AM'}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** `Jan 4` on the business's calendar. */
export function shiftDay(at: string): string {
  const { month, day } = zonedParts(at);
  return `${MONTHS[month - 1]} ${day}`;
}

/** The time, with its day in front when that is not the day of `than` (past midnight). */
export const clockUnlessDay = (at: string, than: string): string =>
  businessDate(at) === businessDate(than) ? clockSeconds(at) : `${shiftDay(at)}, ${clockSeconds(at)}`;

/** `43.653226, -79.383184` */
export const placeText = (p: { lat: number; lng: number }): string =>
  `${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}`;

/** Seconds a shift has run so far, or ran, less the break. Null before it starts. */
export function shiftSeconds(
  s: Pick<ShiftDto, 'startedAt' | 'endedAt' | 'breakSeconds' | 'paidSeconds'>,
  nowMs: number,
): number | null {
  if (s.paidSeconds !== null) return s.paidSeconds;
  if (!s.startedAt) return null;
  return Math.max(0, Math.floor((nowMs - Date.parse(s.startedAt)) / 1000) - s.breakSeconds);
}

export const isOpenShift = (status: ShiftStatusDto): boolean =>
  status === 'ASKED' || status === 'WAITING' || status === 'READY' || status === 'RUNNING';

/** `tone` is a `--status-…` colour. */
export const SHIFT_STATUS: Record<ShiftStatusDto, { label: string; tone: string }> = {
  ASKED: { label: 'Asked', tone: 'info' },
  WAITING: { label: 'Needs approval', tone: 'warning' },
  READY: { label: 'Ready to start', tone: 'info' },
  RUNNING: { label: 'Running', tone: 'success' },
  ENDED: { label: 'Ended', tone: 'neutral' },
  DECLINED: { label: 'Declined', tone: 'cancelled' },
  REFUSED: { label: 'Refused', tone: 'cancelled' },
  CANCELLED: { label: 'Cancelled', tone: 'cancelled' },
  EXPIRED: { label: 'Expired', tone: 'cancelled' },
};

/** How it was allowed, beside the operator's name: "Sara (asked)". */
export const SHIFT_ORIGIN: Record<ShiftOriginDto, string> = {
  DISPATCH: 'asked',
  DRIVER: 'approved',
  MANUAL: 'added by hand',
};

export const SHIFT_EVENT: Record<ShiftEventKindDto, string> = {
  ASKED: 'Asked the driver',
  REQUESTED: 'Asked for approval',
  ADDED: 'Added by hand',
  ACCEPTED: 'Accepted',
  DECLINED: 'Declined',
  APPROVED: 'Approved',
  REFUSED: 'Refused',
  WITHDRAWN: 'Withdrew',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired, not started in time',
  REMINDED: 'Sent a reminder',
  STARTED: 'Started',
  ENDED: 'Ended',
  CORRECTED: 'Corrected the times',
  REOPENED: 'Reopened',
  LATE_TAP: 'Phone sent a late tap',
  REPORTED: 'Reported a problem',
  RESOLVED: 'Settled the problem',
  BILLED: 'Put on an invoice',
  BILL_CHANGED: 'Changed the billing',
  UNBILLED: 'Taken off the invoice',
};

export interface ShiftWarning {
  kind: 'approval' | 'issue' | 'noAnswer' | 'notStarted' | 'tooLong' | 'inactive';
  text: string;
}

/**
 * What about this shift needs somebody now, most important first. The page, the number in
 * the menu and the marks all ask this one function, so they can never disagree.
 */
export function shiftWarnings(s: ShiftDto, nowMs: number): ShiftWarning[] {
  const out: ShiftWarning[] = [];
  const since = (at: string | null) => (at ? nowMs - Date.parse(at) : -Infinity);
  const after = (a: string, b: string | null) =>
    b && Date.parse(b) > Date.parse(a) ? b : a;

  if (s.status === 'WAITING') out.push({ kind: 'approval', text: 'Waiting for your approval' });
  if (s.issue) {
    out.push({
      kind: 'issue',
      text: s.issue.from === 'DRIVER' ? 'The driver reported a problem' : 'Please check the times',
    });
  }
  if (isOpenShift(s.status) && !s.driver.active) {
    out.push({ kind: 'inactive', text: 'This driver is deactivated' });
  }
  if (s.status === 'ASKED' && since(s.requestedAt) > NO_ANSWER_MS) {
    out.push({ kind: 'noAnswer', text: 'No answer yet' });
  }
  if (s.status === 'READY' && s.readyAt && since(after(s.readyAt, s.plannedStartAt)) > NOT_STARTED_MS) {
    out.push({ kind: 'notStarted', text: 'Not started yet' });
  }
  if (s.status === 'RUNNING' && since(s.startedAt) > TOO_LONG_MS) {
    out.push({ kind: 'tooLong', text: 'Running for more than 12 hours' });
  }
  return out;
}
