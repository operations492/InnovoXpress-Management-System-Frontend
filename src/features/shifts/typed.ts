import { businessDate, businessTodayISO, wallToMoment, zonedParts } from '@/domain/businessTime';
import { parseHms } from '@/domain/shifts';

/* A time as it is typed: a day and a clock time to the second, in the business's zone. */

export interface Typed {
  /** YYYY-MM-DD */
  date: string;
  /** HH:MM:SS; the browser leaves the seconds out when they are 0. */
  time: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

export const today = (): Typed => ({ date: businessTodayISO(), time: '' });

export function typedOf(at: string): Typed {
  const { hour, minute, second } = zonedParts(at);
  return { date: businessDate(at), time: `${pad(hour)}:${pad(minute)}:${pad(second)}` };
}

/** The moment that was typed. Undefined while the day or the time is still empty. */
export function momentOf({ date, time }: Typed): string | undefined {
  if (!date || !time) return undefined;
  const [y, m, d] = date.split('-').map(Number);
  const [h, min, s = 0] = time.split(':').map(Number);
  return wallToMoment(new Date(y, m - 1, d, h, min, s)).toISOString();
}

/** Seconds of a typed break; empty is none. */
export const breakOf = (text: string): number => parseHms(text) ?? 0;
