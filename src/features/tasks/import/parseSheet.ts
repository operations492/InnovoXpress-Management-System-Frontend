/**
 * Turning a spreadsheet grid into order payloads. Pure: no React, no network, no SheetJS — the grid
 * arrives as plain strings from `readWorkbook.ts`, and the address lookup's answer arrives as a `Pin`.
 *
 * Client manifests are messy: title rows above the header, a blank spacer, a "TOTAL" row at the
 * bottom, units written into the street line. Each step here tolerates one of those.
 */
import {
  LEARNED_LATER,
  SKIP_COLUMN_HINT,
  TIME_FIELDS,
  fieldForHeader,
  normaliseHeader,
  type ImportFieldKey,
  type TimeField,
} from './importFields';
import { parseTimeCell, type ImportInstants } from './importTimes';

export type Grid = string[][];

/**
 * A read sheet: `exact` holds, in the same positions, what the grid's text hides — the moment in a real
 * Excel date or time cell, and the error ("#N/A") in a cell that would look empty.
 */
export interface SheetCells {
  grid: Grid;
  /** '' (or nothing) everywhere else. */
  exact: Grid;
}

/** One entry per column: the field that column feeds, or null to ignore it. */
export type Mapping = (ImportFieldKey | null)[];

export interface ImportRow {
  /** 1-based spreadsheet row number (grid index + 1), so messages match what the operator sees. */
  sourceRow: number;
  /** Trimmed, non-empty values only — a blank cell leaves its key absent. */
  values: Partial<Record<ImportFieldKey, string>>;
}

/** The address lookup's answer for a row. Structurally compatible with `AddressSuggestion`. */
export interface Pin {
  line1?: string;
  city?: string;
  province?: string;
  postcode?: string;
  lat: number;
  lng: number;
}

export interface ServiceLevelRef {
  id: string;
  name: string;
}

/** Settings chosen once for the whole file. */
export interface FileDefaults {
  clientId: string;
  customerName: string;
  pickup: {
    name?: string;
    line1: string;
    city: string;
    province?: string;
    postcode?: string;
    phone?: string;
    lat: number;
    lng: number;
  };
  /** For rows whose own service level cell is empty. */
  serviceLevelId?: string | null;
  serviceLevels: ServiceLevelRef[];
}

/**
 * The backend's create body, exactly. It is `.strict()` — an unknown key is a 400 — and blank strings
 * fail `min(1)`, so empty optional fields are omitted, never sent as "".
 */
export interface CreateOrderPayload {
  clientId: string;
  clientReference?: string;
  serviceLevelId?: string;
  sender: {
    name: string;
    line1: string;
    city: string;
    phone?: string;
    province?: string;
    postcode?: string;
    lat?: number;
    lng?: number;
  };
  receiver: {
    name: string;
    line1: string;
    city: string;
    phone?: string;
    email?: string;
    province?: string;
    postcode?: string;
    notes?: string;
    lat?: number;
    lng?: number;
  };
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  items: Array<{ description: string; qty?: number; weightLb?: number; barcode?: string }>;
}

// ---------------------------------------------------------------------------------------------------
// Header detection and column matching
// ---------------------------------------------------------------------------------------------------

/**
 * The row (within `maxScan`) whose cells name the most distinct known fields — at least two — or -1.
 * Two, not one, so a title like "Notes" or "Reference: X" above the table is not mistaken for it; the
 * most, not the first, so a "Service: | Express | PO Number: | 4512" line above it is not either.
 *
 * A row naming the receiver or the address beats any that names neither, however many that names: the
 * second line of a two-line header ("Ready time | Pickup before | …"), or an item summary under a short table.
 * (Orders only: another import's `match` never answers those two.)
 */
export function findHeaderRow(
  grid: Grid,
  maxScan = 15,
  match: (header: string) => string | null = fieldForHeader,
): number {
  const limit = Math.min(grid.length, maxScan);
  let best = -1;
  let most = 1;
  let bestIsTable = false;
  for (let i = 0; i < limit; i++) {
    const fields = new Set<string>();
    for (const cell of grid[i] ?? []) {
      const f = match(cell ?? '');
      if (f) fields.add(f);
    }
    const isTable = fields.has('receiverName') || fields.has('address');
    if (fields.size > 1 && (isTable === bestIsTable ? fields.size > most : isTable)) {
      best = i;
      most = fields.size;
      bestIsTable = isTable;
    }
  }
  return best;
}

/**
 * Guess each column's field from its header. Each field is used once: the first column wins. Names the
 * import learned later come second, so a file with "PO Number" and "Order No" still matches Order No.
 */
export function autoMatch(headers: string[]): Mapping;
export function autoMatch<K extends string>(headers: string[], match: (header: string) => K | null): (K | null)[];
export function autoMatch(
  headers: string[],
  match: (header: string) => string | null = fieldForHeader,
): (string | null)[] {
  const used = new Set<string>();
  const out: (string | null)[] = headers.map(() => null);
  for (const later of [false, true]) {
    headers.forEach((h, i) => {
      const f = match(h ?? '');
      if (!f || used.has(f) || LEARNED_LATER.has(normaliseHeader(h)) !== later) return;
      used.add(f);
      out[i] = f;
    });
  }
  return out;
}

/** How a formula that failed shows itself: "#N/A", "#VALUE!", "#NAME?". Not "#1042", as some clients write a number. */
const EXCEL_ERROR_RE = /^#(?:N\/A|GETTING_DATA|[A-Z][A-Z0-9_/]*[!?])$/i;

const isTimeField = (f: ImportFieldKey): f is TimeField => (TIME_FIELDS as readonly string[]).includes(f);

/**
 * The data rows under `headerRow`, keyed by field. Drops rows that are entirely blank, and rows with
 * neither a receiver name nor an address — which is what a "TOTAL" summary row looks like. The times and
 * the service level take the `exact` cell when there is one: a real date shown as "12/11/26" is not
 * ambiguous, and a failed lookup ("#N/A") is not the empty cell that means "use the standard one".
 * The External ID takes only the error: anything else is the number exactly as the cell shows it.
 */
export function extractRows(grid: Grid, headerRow: number, mapping: Mapping, exact: Grid = []): ImportRow[] {
  const rows: ImportRow[] = [];
  for (let i = headerRow + 1; i < grid.length; i++) {
    const cells = grid[i] ?? [];
    if (cells.every((c) => !(c ?? '').trim())) continue;

    const values: Partial<Record<ImportFieldKey, string>> = {};
    mapping.forEach((field, col) => {
      if (!field) return;
      const hidden = exact[i]?.[col] ?? '';
      const readsExact =
        isTimeField(field) || field === 'serviceLevel' || (field === 'externalId' && EXCEL_ERROR_RE.test(hidden));
      const v = ((readsExact && hidden) || (cells[col] ?? '')).trim();
      // A field mapped twice by hand keeps its first non-empty value.
      if (v && values[field] === undefined) values[field] = v;
    });

    if (!values.receiverName && !values.address) continue;
    rows.push({ sourceRow: i + 1, values });
  }
  return rows;
}

/** In a normalised header: "duedate", "deliverydatetime" — not "updatedby". */
const NAMES_A_DATE = /(?<!up)date(?!d)/;

/**
 * Headers of the unmatched columns that may hold the other half of a time: one that names a date, or a
 * second one for a time whose column is already chosen. A field reads one column, so of "Due date" and
 * "Due time" one is lost. Empty when no time in the file is missing its date or its hour.
 */
export function unreadTimeColumns({ grid, exact }: SheetCells, headerRow: number, mapping: Mapping): string[] {
  const unread = (grid[headerRow] ?? []).filter((header, i) => {
    if (mapping[i]) return false;
    const field = fieldForHeader(header);
    const second = field !== null && isTimeField(field) && mapping.includes(field);
    return second || NAMES_A_DATE.test(normaliseHeader(header));
  });
  if (!unread.length) return [];

  const isHalf = (text: string | undefined) => {
    const cell = text ? parseTimeCell(text) : 'unreadable';
    return typeof cell === 'object' && !(cell.date && cell.time);
  };
  const lost = extractRows(grid, headerRow, mapping, exact).some((r) => TIME_FIELDS.some((f) => isHalf(r.values[f])));
  return lost ? unread : [];
}

// ---------------------------------------------------------------------------------------------------
// Value parsing and validation
// ---------------------------------------------------------------------------------------------------

/** A whole number ≥ 1, or null when the text is not one. */
export function parsePieces(s: string | undefined): number | null {
  const t = (s ?? '').trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

/** A number ≥ 0 with an optional "lb" / "lbs" unit ("2.5", "2.5 lb", "2.5lbs"), or null. */
export function parseWeight(s: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:lbs?|pounds?)?\.?$/i.exec((s ?? '').trim());
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** A long number as Excel shows it, its last digits gone: "7.02321E+15". */
const CUT_NUMBER_RE = /^\d(?:\.\d+)?E\+\d+$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const levelKey = (s: string) => s.toLowerCase().replace(/\s+/g, '');

/**
 * The service level a cell names, ignoring capitals and spaces, or null. Names are unique only as
 * written, so two levels that differ by a capital match only when the cell spells one of them exactly.
 */
export function matchServiceLevel(text: string, levels: ServiceLevelRef[]): ServiceLevelRef | null {
  const exact = levels.find((l) => l.name === text.trim());
  if (exact) return exact;
  const key = levelKey(text);
  const alike = levels.filter((l) => levelKey(l.name) === key);
  return alike.length === 1 ? alike[0]! : null;
}

/**
 * Human-readable problems with one row; empty when it can be imported. "City is missing" is only
 * judged once the address lookup has finished (`pin !== undefined`), because the lookup fills it.
 * The row's times are judged on their own, by `resolveRowTimes`.
 */
export function validateRow(row: ImportRow, pin?: Pin | null, levels: ServiceLevelRef[] = []): string[] {
  const v = row.values;
  const problems: string[] = [];
  if (!v.receiverName) problems.push('Receiver name is missing');
  if (!v.address) problems.push('Address is missing');
  if (v.pieces !== undefined && parsePieces(v.pieces) === null) {
    problems.push(`Pieces must be a whole number of 1 or more (got "${v.pieces}")`);
  }
  if (v.weightLb !== undefined && parseWeight(v.weightLb) === null) {
    problems.push(`Weight must be a number of 0 or more (got "${v.weightLb}")`);
  }
  if (v.email !== undefined && !EMAIL_RE.test(v.email)) {
    problems.push(`Email doesn't look valid (got "${v.email}")`);
  }
  if (v.externalId !== undefined && CUT_NUMBER_RE.test(v.externalId)) {
    problems.push(
      `External ID was cut short by Excel (got "${v.externalId}"). Format that column as Text in Excel and enter the numbers again`,
    );
  }
  // It becomes the order's main number and barcode.
  if (v.externalId !== undefined && EXCEL_ERROR_RE.test(v.externalId)) {
    problems.push(`External ID can't be read (got "${v.externalId}"). Correct that cell in Excel, or leave it empty`);
  }
  if (v.serviceLevel !== undefined && !matchServiceLevel(v.serviceLevel, levels)) {
    problems.push(`Service level "${v.serviceLevel}" doesn't match one in the system. ${SKIP_COLUMN_HINT}`);
  }
  if (pin !== undefined && !v.city && !pin?.city) problems.push('City is missing');
  return problems;
}

/** Indices into `rows` whose External ID (trimmed, case-insensitive) appears more than once. An error is no ID. */
export function duplicateExternalIds(rows: ImportRow[]): Set<number> {
  const byId = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const id = (r.values.externalId ?? '').trim().toLowerCase();
    if (!id || EXCEL_ERROR_RE.test(id)) return;
    const list = byId.get(id);
    if (list) list.push(i);
    else byId.set(id, [i]);
  });
  const dupes = new Set<number>();
  for (const list of byId.values()) if (list.length > 1) list.forEach((i) => dupes.add(i));
  return dupes;
}

// ---------------------------------------------------------------------------------------------------
// Address lookup query
// ---------------------------------------------------------------------------------------------------

// A unit id is a number with an optional letter ("4", "4B") or a letter with an optional number
// ("B", "B2"), and must end on a word boundary — so "Ste Catherine St" is never read as unit "C".
const UNIT_ID = String.raw`(?:\d+[a-z]?|[a-z]\d*)\b`;
const UNIT_WORD = String.raw`(?:unit|suite|ste|apt|apartment)`;
// "Unit 4 -", "Suite 101,", "Apt 3", "#12 " at the start …
const LEADING_UNIT = new RegExp(
  String.raw`^\s*(?:${UNIT_WORD}[.\s#]+|#\s*)${UNIT_ID}\s*[-,:;]?\s*`,
  'i',
);
// … and ", Unit 4", " Suite 101", " Apt 3", " #12" at the end.
const TRAILING_UNIT = new RegExp(String.raw`[\s,]+(?:${UNIT_WORD}[.\s#]+|#\s*)${UNIT_ID}\s*$`, 'i');

/** The street line with unit / suite text removed, for the lookup only. Never empties it. */
function streetForLookup(address: string): string {
  const cleaned = address
    .replace(LEADING_UNIT, '')
    .replace(TRAILING_UNIT, '')
    .replace(/[\s,;-]+$/, '')
    .trim();
  return cleaned || address.trim();
}

/**
 * The text sent to the address lookup: street (unit / suite removed), city, province, postal code,
 * empties skipped. The order's saved address keeps the sheet's original text; this only cleans the
 * query, because a geocoder given "Unit 4 - 12 Main St" tends to match the wrong building or none.
 */
export function geocodeQuery(row: ImportRow): string {
  const v = row.values;
  return [v.address ? streetForLookup(v.address) : '', v.city, v.province, v.postcode]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join(', ');
}

// ---------------------------------------------------------------------------------------------------
// Province names → codes
// ---------------------------------------------------------------------------------------------------

const PROVINCE_CODES: ReadonlyMap<string, string> = new Map([
  ['ontario', 'ON'],
  ['quebec', 'QC'],
  ['british columbia', 'BC'],
  ['alberta', 'AB'],
  ['manitoba', 'MB'],
  ['saskatchewan', 'SK'],
  ['nova scotia', 'NS'],
  ['new brunswick', 'NB'],
  ['newfoundland and labrador', 'NL'],
  ['newfoundland', 'NL'],
  ['prince edward island', 'PE'],
  ['pei', 'PE'],
  ['northwest territories', 'NT'],
  ['nunavut', 'NU'],
  ['yukon', 'YT'],
  ['yukon territory', 'YT'],
]);

/**
 * A full province name ("Ontario", "Québec") as its two-letter code; a two-letter input uppercased;
 * anything else trimmed and returned as is — addresses are never validated, only tidied.
 */
export function provinceCode(s: string): string {
  const trimmed = s.trim();
  const key = trimmed
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.\s]+/g, ' ')
    .trim();
  const code = PROVINCE_CODES.get(key);
  if (code) return code;
  if (/^[a-z]{2}$/i.test(trimmed)) return trimmed.toUpperCase();
  return trimmed;
}

// ---------------------------------------------------------------------------------------------------
// Payload
// ---------------------------------------------------------------------------------------------------

/** Copy only non-empty strings and finite numbers; the strict create body rejects "". */
function compact<T extends Record<string, string | number | undefined | null>>(
  obj: T,
): { [K in keyof T]?: Exclude<T[K], null | undefined> } {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out as { [K in keyof T]?: Exclude<T[K], null | undefined> };
}

/**
 * One row as the create body. The sender is the file's pickup. The receiver's text comes from the
 * sheet where it has it — the operator's data wins — and from the lookup's pin where it does not;
 * the coordinate always comes from the pin. `times` are the row's own, from `resolveRowTimes`.
 */
export function buildPayload(
  row: ImportRow,
  d: FileDefaults,
  pin: Pin | null,
  times: ImportInstants,
): CreateOrderPayload {
  const v = row.values;
  const p = d.pickup;

  const sender: CreateOrderPayload['sender'] = {
    name: (p.name ?? '').trim() || d.customerName.trim(),
    line1: p.line1.trim(),
    city: p.city.trim(),
    ...compact({
      phone: p.phone,
      province: p.province ? provinceCode(p.province) : undefined,
      postcode: p.postcode,
      lat: p.lat,
      lng: p.lng,
    }),
  };

  const province = v.province ? provinceCode(v.province) : pin?.province;
  const receiver: CreateOrderPayload['receiver'] = {
    name: (v.receiverName ?? '').trim(),
    line1: (v.address || pin?.line1 || '').trim(),
    city: (v.city || pin?.city || '').trim(),
    ...compact({
      phone: v.phone,
      email: v.email,
      province,
      postcode: v.postcode || pin?.postcode,
      notes: v.notes,
      lat: pin?.lat,
      lng: pin?.lng,
    }),
  };

  const weightLb = parseWeight(v.weightLb);
  const item: CreateOrderPayload['items'][number] = {
    description: (v.description ?? '').trim() || 'Package',
    qty: parsePieces(v.pieces) ?? 1,
    ...compact({ weightLb: weightLb ?? undefined, barcode: v.itemReference }),
  };

  const level = v.serviceLevel === undefined ? null : matchServiceLevel(v.serviceLevel, d.serviceLevels);
  // The level sets the price: never create the order quietly without the one the file asked for.
  if (v.serviceLevel !== undefined && !level) throw new Error(`Service level "${v.serviceLevel}" is no longer offered`);

  return {
    clientId: d.clientId,
    ...compact({ clientReference: v.externalId, serviceLevelId: level?.id ?? d.serviceLevelId }),
    sender,
    receiver,
    ...times,
    items: [item],
  };
}
