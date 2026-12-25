/**
 * The times of an import. The operator picks one date for the file; each row may
 * bring its own times, and what a row leaves out gets the standard day. Everything
 * is read on the BUSINESS clock (never the browser's) and turned into instants here.
 */
import { businessNow, zonedParts } from '@/domain/businessTime';
import { minutesToLabel } from '@/domain/format';
import { SKIP_COLUMN_HINT, TIME_FIELDS, fieldLabel } from './importFields';
import type { ImportFieldKey, TimeField } from './importFields';

export type ImportInstants = Record<TimeField, string>;

/** One row's four times, or the plain-language reasons they cannot be made. */
export interface RowTimes {
  /** null when there are `problems`. */
  instants: ImportInstants | null;
  /** The deadline on the business clock, "YYYY-MM-DDTHH:MM"; '' when there are `problems`. */
  deliverBefore: string;
  /** The file gave this row no Deliver before time, so its hour is the standard one. */
  standard: boolean;
  problems: string[];
}

/** What a row gets where the file says nothing. */
export const STANDARD_DAY: Record<TimeField, string> = {
  pickupAfter: '09:00',
  pickupBefore: '12:00',
  deliverAfter: '12:00',
  deliverBefore: '21:00',
};

/** From 17:00 a manifest is for tomorrow's run. */
const LATE_HOUR = 17;

const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" on the business calendar. */
export function defaultImportDate(): string {
  const now = businessNow();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() >= LATE_HOUR ? 1 : 0));
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** How far the business clock runs ahead of UTC at that moment. */
function businessOffset(at: number): number {
  const p = zonedParts(at);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
}

/**
 * A business-zone date + time as a real instant, or null when either is malformed. The same sum as
 * `wallToMoment`, which takes a local Date: an hour that THIS computer's clock skips on its own
 * clock-change night cannot be written as one, and would come out an hour late.
 */
export function businessInstant(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
  if (!d || !t) return null;
  const wall = Date.UTC(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  // Twice, so a time beside the business's own clock change lands on the right side of it.
  const near = wall - businessOffset(wall);
  return new Date(wall - businessOffset(near));
}

// ---------------------------------------------------------------------------------------------------
// Reading one cell
// ---------------------------------------------------------------------------------------------------

/**
 * A real Excel date or time cell as text `parseTimeCell` reads exactly, however the sheet formats it.
 * `d` carries the cell's own clock in its UTC fields. Excel stores a bare time on its day zero; any
 * other day that early is a duration ("25:00"), which is '' here so the cell is judged as it displays.
 */
export function excelTimeText(d: Date): string {
  if (Number.isNaN(d.getTime())) return '';
  // Excel keeps times as fractions of a day: 11:00 can arrive as 10:59:59.999, so the seconds are rounded
  // and then dropped. Never into the next day: 23:59:59.999 is how an export writes the end of this one.
  const rounded = Math.round(d.getTime() / 1000) * 1000;
  const iso = new Date(rounded % 86_400_000 === 0 ? d : rounded).toISOString();
  const day = iso.slice(0, 10);
  const time = iso.slice(11, 16);
  if (day < '1905') return day === '1899-12-31' || day === '1904-01-01' ? time : '';
  return `${day} ${time}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** "YYYY-MM-DD", or null for a day that does not exist (31 February). */
function calendarDay(year: number, month: number, day: number): string | null {
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? `${year}-${pad(month)}-${pad(day)}` : null;
}

const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/** Every day the text could mean: none, one, or two for "12/11/26". */
function possibleDays(text: string): string[] {
  const s = text.replace(/^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?,?\s+/, '');

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
  if (m) return [calendarDay(Number(m[1]), Number(m[2]), Number(m[3]))].filter((d) => d !== null);

  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})$/.exec(s);
  if (m) {
    const [a, b, y] = [Number(m[1]), Number(m[2]), fullYear(m[3]!)];
    return [...new Set([calendarDay(y, a, b), calendarDay(y, b, a)])].filter((d) => d !== null);
  }

  // "Dec 11, 2026" and "11-Dec-26".
  m = /^([a-z]{3,9})\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{4}|\d{2})$/.exec(s);
  const dayFirst = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4}|\d{2})$/.exec(s);
  const [name, day, year] = m ? [m[1], m[2], m[3]] : dayFirst ? [dayFirst[2], dayFirst[1], dayFirst[3]] : [];
  if (!name || !day || !year) return [];
  const month = MONTHS.indexOf(name.slice(0, 3)) + 1;
  return month ? [calendarDay(fullYear(year), month, Number(day))].filter((d) => d !== null) : [];
}

/**
 * A cell as a date, a time of day, or both: "11:00", "2 PM", "2026-12-11", "Dec 11, 2026 2:30 PM".
 * Never guesses: text that fits nothing is `unreadable`, and a date with two readings is `ambiguous`.
 * Midnight beside a date is how Excel and most exports write "a date, no time", so it reads as that.
 */
export function parseTimeCell(
  text: string,
): { date: string | null; time: string | null } | 'unreadable' | 'ambiguous' {
  const s = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/(?<=[\d ])([ap])\.? ?m\.?$/, '$1m');

  let rest = s;
  let time: string | null = null;
  const t = /(?:^|[ ,t])(\d{1,2})(?::(\d{2})(?::\d{2}(?:\.\d+)?)?)? ?(am|pm)?$/.exec(s);
  if (t && (t[2] || t[3])) {
    let hour = Number(t[1]);
    const minute = Number(t[2] ?? 0);
    if (minute > 59 || (t[3] ? hour < 1 || hour > 12 : hour > 23)) return 'unreadable';
    if (t[3]) hour = (hour % 12) + (t[3] === 'pm' ? 12 : 0);
    time = `${pad(hour)}:${pad(minute)}`;
    rest = s.slice(0, t.index).replace(/[ ,]+$/, '');
    if (!rest) return { date: null, time };
  }

  const days = possibleDays(rest);
  if (days.length > 1) return 'ambiguous';
  return days.length ? { date: days[0]!, time: time === '00:00' ? null : time } : 'unreadable';
}

// ---------------------------------------------------------------------------------------------------
// One row's four times
// ---------------------------------------------------------------------------------------------------

// Wall-clock moments are "YYYY-MM-DDTHH:MM" strings, so comparing them is comparing text.
const dayOf = (wall: string) => wall.slice(0, 10);
const clockOf = (wall: string) => wall.slice(11);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const inOrder = (texts: Array<string | undefined>) => texts.filter((x) => x !== undefined).sort();
const earliest = (...texts: Array<string | undefined>) => inOrder(texts)[0]!;
const latest = (...texts: Array<string | undefined>) => inOrder(texts).at(-1)!;
const clockLabel = (wall: string) => minutesToLabel(Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14)));

/**
 * The four times of one row. A cell with only a time uses `fileDate`; a cell with only a date uses that
 * column's standard time. What the row leaves out is the standard day fitted around what it gives: only
 * "Deliver before 11:00" → pickup from 09:00, deliver between 09:00 and 11:00.
 */
export function resolveRowTimes(values: Partial<Record<ImportFieldKey, string>>, fileDate: string): RowTimes {
  const problems: string[] = [];
  const typed: Partial<Record<TimeField, string>> = {};
  let standard = true;
  for (const f of TIME_FIELDS) {
    const text = values[f];
    if (!text) continue;
    const cell = parseTimeCell(text);
    if (cell === 'unreadable') {
      problems.push(
        `${fieldLabel(f)} can't be read (got "${text}"). Write it like 14:30 or 2026-12-31 14:30. ${SKIP_COLUMN_HINT}`,
      );
    } else if (cell === 'ambiguous') {
      problems.push(`${fieldLabel(f)} could mean two dates (got "${text}"). Write it like 2026-12-31`);
    } else {
      typed[f] = `${cell.date ?? fileDate}T${cell.time ?? STANDARD_DAY[f]}`;
      if (f === 'deliverBefore') standard = cell.time === null;
    }
  }
  const refused = (messages: string[]): RowTimes => ({ instants: null, deliverBefore: '', standard, problems: messages });
  if (problems.length) return refused(problems);

  // Pickup opens at the standard hour, on the file's date or on an earlier day the row itself names. A
  // limit already past by then leaves nothing to fit: usually "5:00" for 5 PM, so it is asked, not guessed.
  let { pickupAfter, deliverBefore } = typed;
  if (!pickupAfter) {
    const day = earliest(fileDate, typed.pickupBefore && dayOf(typed.pickupBefore), typed.deliverBefore && dayOf(typed.deliverBefore));
    pickupAfter = `${day}T${STANDARD_DAY.pickupAfter}`;
    for (const f of ['pickupBefore', 'deliverBefore'] as const) {
      if (typed[f] && typed[f] <= pickupAfter) {
        problems.push(
          `${fieldLabel(f)} is ${clockLabel(typed[f])}, but pickup opens at ${clockLabel(pickupAfter)}. Check AM or PM, or fill in Pickup after`,
        );
      }
    }
    if (problems.length) return refused(problems);
  }

  // The deadline is the first standard closing hour once everything the row gives has started.
  if (!deliverBefore) {
    const begun = latest(pickupAfter, typed.pickupBefore, typed.deliverAfter);
    const day = latest(fileDate, dayOf(begun));
    deliverBefore = `${day}T${STANDARD_DAY.deliverBefore}`;
    if (deliverBefore <= begun) deliverBefore = `${nextDay(day)}T${STANDARD_DAY.deliverBefore}`;
  }

  // The two middle times are the standard ones when they fall inside, else as wide as the row allows. On the
  // edge is not inside: "Ready time 12:00" would get a pickup window of no minutes.
  const [opens, closes] = [pickupAfter, deliverBefore];
  const inside = (time: string, otherwise: string) => {
    const wall = `${dayOf(opens)}T${time}`;
    return wall > opens && wall < closes ? wall : otherwise;
  };
  const pickupBefore = typed.pickupBefore ?? inside(STANDARD_DAY.pickupBefore, closes);
  const deliverAfter = typed.deliverAfter ?? inside(STANDARD_DAY.deliverAfter, opens);

  if (closes < opens) return refused(['Delivery window ends before pickup opens']);
  if (pickupBefore < opens) problems.push('Pickup window ends before it starts');
  if (closes < deliverAfter) problems.push('Delivery window ends before it starts');
  if (problems.length) return refused(problems);

  const walls: Record<TimeField, string> = { pickupAfter, pickupBefore, deliverAfter, deliverBefore };
  const instants = {} as ImportInstants;
  for (const f of TIME_FIELDS) {
    const at = businessInstant(dayOf(walls[f]), clockOf(walls[f]));
    if (!at) return refused(['The date chosen for this file is not valid']);
    instants[f] = at.toISOString();
  }
  return { instants, deliverBefore, standard, problems };
}
