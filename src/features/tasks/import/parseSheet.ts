/**
 * Turning a spreadsheet grid into order payloads. Pure: no React, no network, no SheetJS — the grid
 * arrives as plain strings from `readWorkbook.ts`, and the address lookup's answer arrives as a `Pin`.
 *
 * Client manifests are messy: title rows above the header, a blank spacer, a "TOTAL" row at the
 * bottom, units written into the street line. Each step here tolerates one of those.
 */
import { fieldForHeader, type ImportFieldKey } from './importFields';

export type Grid = string[][];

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

/** Settings chosen once for the whole file. Times are ISO strings. */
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
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  serviceLevelId?: string | null;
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
 * The first row (within `maxScan`) whose cells name at least two distinct known fields, or -1.
 * Two, not one, so a title like "Notes" or "Reference: X" above the table is not mistaken for it.
 */
export function findHeaderRow(grid: Grid, maxScan = 15): number {
  const limit = Math.min(grid.length, maxScan);
  for (let i = 0; i < limit; i++) {
    const fields = new Set<ImportFieldKey>();
    for (const cell of grid[i] ?? []) {
      const f = fieldForHeader(cell ?? '');
      if (f) fields.add(f);
    }
    if (fields.size >= 2) return i;
  }
  return -1;
}

/** Guess each column's field from its header. Each field is used once: the first column wins. */
export function autoMatch(headers: string[]): Mapping {
  const used = new Set<ImportFieldKey>();
  return headers.map((h) => {
    const f = fieldForHeader(h ?? '');
    if (!f || used.has(f)) return null;
    used.add(f);
    return f;
  });
}

/**
 * The data rows under `headerRow`, keyed by field. Drops rows that are entirely blank, and rows with
 * neither a receiver name nor an address — which is what a "TOTAL" summary row looks like.
 */
export function extractRows(grid: Grid, headerRow: number, mapping: Mapping): ImportRow[] {
  const rows: ImportRow[] = [];
  for (let i = headerRow + 1; i < grid.length; i++) {
    const cells = grid[i] ?? [];
    if (cells.every((c) => !(c ?? '').trim())) continue;

    const values: Partial<Record<ImportFieldKey, string>> = {};
    mapping.forEach((field, col) => {
      if (!field) return;
      const v = (cells[col] ?? '').trim();
      // A field mapped twice by hand keeps its first non-empty value.
      if (v && values[field] === undefined) values[field] = v;
    });

    if (!values.receiverName && !values.address) continue;
    rows.push({ sourceRow: i + 1, values });
  }
  return rows;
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

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Human-readable problems with one row; empty when it can be imported. "City is missing" is only
 * judged once the address lookup has finished (`pin !== undefined`), because the lookup fills it.
 */
export function validateRow(row: ImportRow, pin?: Pin | null): string[] {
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
  if (pin !== undefined && !v.city && !pin?.city) problems.push('City is missing');
  return problems;
}

/** Indices into `rows` whose External ID (trimmed, case-insensitive) appears more than once. */
export function duplicateExternalIds(rows: ImportRow[]): Set<number> {
  const byId = new Map<string, number[]>();
  rows.forEach((r, i) => {
    const id = (r.values.externalId ?? '').trim().toLowerCase();
    if (!id) return;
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
 * the coordinate always comes from the pin.
 */
export function buildPayload(row: ImportRow, d: FileDefaults, pin: Pin | null): CreateOrderPayload {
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

  return {
    clientId: d.clientId,
    ...compact({ clientReference: v.externalId, serviceLevelId: d.serviceLevelId }),
    sender,
    receiver,
    pickupAfter: d.pickupAfter,
    pickupBefore: d.pickupBefore,
    deliverAfter: d.deliverAfter,
    deliverBefore: d.deliverBefore,
    items: [item],
  };
}
