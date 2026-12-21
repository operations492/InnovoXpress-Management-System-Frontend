/**
 * The one date and two windows an import applies to every order, typed in the
 * BUSINESS time zone (never the browser's) and turned into instants here.
 */
import { businessNow, wallToMoment } from '@/domain/businessTime';

export interface ImportTimes {
  /** "YYYY-MM-DD" on the business calendar. */
  date: string;
  /** "HH:MM" on the business clock. */
  pickupFrom: string;
  pickupTo: string;
  deliverFrom: string;
  deliverTo: string;
}

export interface ImportInstants {
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
}

/** From 17:00 a manifest is for tomorrow's run. */
const LATE_HOUR = 17;

const pad = (n: number) => String(n).padStart(2, '0');

export function defaultImportTimes(): ImportTimes {
  const now = businessNow();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() >= LATE_HOUR ? 1 : 0));
  return {
    date: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`,
    pickupFrom: '09:00',
    pickupTo: '12:00',
    deliverFrom: '12:00',
    deliverTo: '21:00',
  };
}

/** A business-zone date + time as a real instant, or null when either is malformed. */
export function businessInstant(date: string, time: string): Date | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
  if (!d || !t) return null;
  const wall = new Date(Number(d[1]), Number(d[2]) - 1, Number(d[3]), Number(t[1]), Number(t[2]));
  if (Number.isNaN(wall.getTime())) return null;
  return wallToMoment(wall);
}

/** The four ISO instants, or the plain-language reasons they cannot be made. */
export function resolveImportTimes(t: ImportTimes): { instants: ImportInstants | null; errors: string[] } {
  const pa = businessInstant(t.date, t.pickupFrom);
  const pb = businessInstant(t.date, t.pickupTo);
  const da = businessInstant(t.date, t.deliverFrom);
  const db = businessInstant(t.date, t.deliverTo);
  if (!pa || !pb || !da || !db) return { instants: null, errors: ['A date and all four times'] };

  const errors: string[] = [];
  if (pb < pa) errors.push('Pickup window ends before it starts');
  if (db < da) errors.push('Delivery window ends before it starts');
  if (db < pa) errors.push('Delivery window ends before pickup opens');
  if (errors.length) return { instants: null, errors };

  return {
    instants: {
      pickupAfter: pa.toISOString(),
      pickupBefore: pb.toISOString(),
      deliverAfter: da.toISOString(),
      deliverBefore: db.toISOString(),
    },
    errors,
  };
}
