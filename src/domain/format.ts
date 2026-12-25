/**
 * Display formatting — centralized so number and date conventions live in ONE place.
 * The design language uses tabular numerals in tables.
 */

function safe(n: number): number {
  return Number.isFinite(n) ? n : 0;
}

/**
 * A plain decimal for a column whose unit sits in the header ("Total Weight
 * (lb)"): 14 → "14", 1.9 → "1.9", 0.0479 → "0.0479". A blank figure renders
 * as a dash rather than a confident 0, because "not entered" and "zero" differ.
 */
export function decimal(n: number | null | undefined, maxFractionDigits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-CA', { maximumFractionDigits: maxFractionDigits });
}

/** Parse an optional numeric input: blank or unparseable → null, never 0. */
export function parseOptionalNumber(v: string): number | null {
  const s = String(v).trim();
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Integer-ish display of a quantity. */
export function qty(n: number): string {
  return String(safe(n));
}

/**
 * Defensive display for possibly-dirty data: blank / null / undefined → "—",
 * and the literal source-data error sentinel "#ERROR!" → "—" as well.
 * A bad field must never crash a row.
 */
export function dash(v: string | number | null | undefined): string {
  if (v === null || v === undefined) return '—';
  const s = String(v).trim();
  if (s === '' || s === '#ERROR!') return '—';
  return s;
}

/** The two numbers of an order. The API calls the External ID `clientReference`, `Task` calls it `externalId`. */
export interface OrderNumbers {
  orderNo: string | null;
  clientReference?: string | null;
  externalId?: string | null;
}

/** A code as a scanner compares it. Same rule as `normaliseScan` in the backend's `utils/scanMatch.ts`. */
export function scanKey(code: string | null | undefined): string {
  return (code ?? '').replace(/\s+/g, '').toUpperCase();
}

/**
 * The External ID, or null when the order has none. The server stores our own
 * number in that field when nothing was typed, so filled is not enough: it must
 * also differ from ours.
 */
function externalIdOf(o: OrderNumbers): string | null {
  const ref = (o.clientReference ?? o.externalId ?? '').trim();
  return ref && scanKey(ref) !== scanKey(o.orderNo) ? ref : null;
}

/**
 * The number an order goes by: its External ID when it has one, else ours. No
 * screen decides on its own. Our number stays the key for invoices, quotes, file
 * names, alerts and the POD report. Empty for an order the server could not find.
 */
export function mainNumber(o: OrderNumbers): string {
  return externalIdOf(o) ?? o.orderNo ?? '';
}

/** Our number, to show small beside an External ID; null when it is already the main one. */
export function secondNumber(o: OrderNumbers): string | null {
  return externalIdOf(o) ? o.orderNo : null;
}

/** Orders a bulk action refused, for a toast: the first five with their reason, then a count. */
export function nameSome(failed: ({ id: string; message: string } & OrderNumbers)[]): string {
  const named = failed
    .slice(0, 5)
    .map((f) => `${mainNumber(f) || f.id} (${f.message})`)
    .join('; ');
  return failed.length > 5 ? `${named}; and ${failed.length - 5} more` : named;
}

/** The longest External ID a label's barcode can hold. The backend prints by the same limit. */
export const BARCODE_MAX = 28;

/** Can a barcode carry this External ID? Plain keyboard characters only, and not too long. */
export function fitsBarcode(externalId: string): boolean {
  const ref = externalId.trim();
  return ref.length <= BARCODE_MAX && /^[\x20-\x7e]*$/.test(ref);
}

/**
 * LABELS_USE_EXTERNAL_ID on the server, as `/api/auth/me` said it. Off for a server that does
 * not say: it is from before that setting, and prints our number on every label.
 */
let labelsUseExternalId = false;
export function setLabelsUseExternalId(on: boolean | undefined): void {
  labelsUseExternalId = on === true;
}

/** The External ID in the bars of labels printed so far, or null: then they carry our number, which always scans. */
export function externalIdOnLabels(o: OrderNumbers): string | null {
  const ref = externalIdOf(o);
  return ref && labelsUseExternalId && fitsBarcode(ref) ? ref : null;
}

/** Parse a possibly unit-suffixed weight string to a number ("0.50 KG" → 0.5). */
export function parseWeight(v: string): number {
  const n = parseFloat(String(v).replace(/[^0-9.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* ----------------------------------------------------- Date / time helpers */

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

/** Date → ISO date string "YYYY-MM-DD" (local). */
export function toISO(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** "YYYY-MM-DD" (or a longer datetime) → "Jun 16". */
export function shortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
  if (!m) return iso;
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
}

/** A from/to ISO pair → "Jun 29 - Jul 2" / "Jun 16" / "All Days". */
export function dateRangeLabel(from: string | null, to: string | null): string {
  if (from && to) return from === to ? shortDate(from) : `${shortDate(from)} - ${shortDate(to)}`;
  if (to) return `Until ${shortDate(to)}`;
  if (from) return `From ${shortDate(from)}`;
  return 'All Days';
}

/** Minutes since midnight → "12:00 AM" / "1:30 PM". */
export function minutesToLabel(min: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.round(min)));
  let h = Math.floor(clamped / 60);
  const m = clamped % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ampm}`;
}

/** Parse the time-of-day (minutes since midnight) from a "… HH:MM AM/PM" string. */
export function timeOfDayMinutes(full: string): number | null {
  const m = /(\d{1,2}):(\d{2})\s*(AM|PM)/i.exec(full ?? '');
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}
