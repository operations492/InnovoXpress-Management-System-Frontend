/*
 * The money of a driver shift, worked out as the server does it (its utils/shiftMoney.ts),
 * so the amount shown while typing is the amount that is saved.
 */

export const money = (n: number) => `$${n.toFixed(2)}`;

/** seconds × cents an hour ÷ 3600 in whole cents, halves up. Whole numbers only, rounded once. */
export const shiftCents = (seconds: number, rateCents: number): number =>
  Math.floor((2 * seconds * rateCents + 3600) / 7200);

/** Whole cents from `45`, `45.5` or `45.50`. Null when it is not a rate above zero. */
export function parseRate(text: string): number | null {
  const m = /^(\d{1,4})(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) || null;
}

/** `2 jobs · 3 driver shifts`. An invoice with only shifts does not say `0 jobs`. */
export function invoiceCounts(jobs: number, shifts: number): string {
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return [
    jobs > 0 || !shifts ? count(jobs, 'job') : '',
    shifts > 0 ? count(shifts, 'driver shift') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
