/**
 * Reading a drivers file: which column is what, and what each row means for the
 * drivers who are there already. Pure, no React: DriverImportDialog shows and
 * sends what these functions say.
 */
import { z } from 'zod';
import type { ImportDriverRow } from '@/lib/api';
import type { Driver } from '@/domain/driver';
import { headerMatcher, normaliseHeader } from '@/features/tasks/import/importFields';
import type { ImportField } from '@/features/tasks/import/importFields';
import type { Grid } from '@/features/tasks/import/parseSheet';

export type DriverFieldKey = 'name' | 'email' | 'phone' | 'code' | 'password' | 'inHouse';
export type DriverMapping = (DriverFieldKey | null)[];

export const DRIVER_FIELDS: ImportField<DriverFieldKey>[] = [
  { key: 'name', label: 'Name', required: true, synonyms: ['name', 'displayname', 'fullname', 'drivername', 'driver'] },
  { key: 'email', label: 'Email', required: true, synonyms: ['email', 'emailaddress', 'loginemail', 'mail'] },
  {
    key: 'phone',
    label: 'Phone',
    required: false,
    synonyms: [
      'phone',
      'phonenumber',
      'mobile',
      'mobilenumber',
      'cell',
      'cellphone',
      'contact',
      'contactnumber',
      'telephone',
    ],
  },
  {
    key: 'code',
    label: 'External ID',
    required: false,
    synonyms: ['externalid', 'loginname', 'login', 'username', 'drivercode', 'code', 'driverid', 'employeeid'],
  },
  {
    key: 'password',
    label: 'Password',
    required: false,
    synonyms: ['password', 'pass', 'pwd', 'apppassword', 'loginpassword', 'defaultpassword', 'temporarypassword'],
    secret: true,
  },
  { key: 'inHouse', label: 'In-house', required: false, synonyms: ['inhouse', 'isinhouse', 'inhousedriver'] },
];

export const driverFieldFor = headerMatcher(DRIVER_FIELDS);

export const DRIVER_TEMPLATE = {
  headers: DRIVER_FIELDS.map((f) => f.label),
  example: ['Jane Doe', 'jane.doe@example.com', '4165550100', 'DRV-100', '', 'no'],
  sheet: 'Drivers',
  file: 'innovo-drivers-template.xlsx',
};

/* -------------------------------------------------------------- reading */

export interface DriverRow {
  /** 1-based spreadsheet row number, so messages match what the operator sees. */
  sourceRow: number;
  name: string;
  email: string;
  phone: string;
  code: string;
  password: string;
  /** undefined: neither the row nor the switch says. */
  inHouse: boolean | undefined;
}

const EMAIL = z.email();
export const isEmail = (text: string): boolean => EMAIL.safeParse(text).success;

/**
 * The first address of a cell that holds several. A cell with anything else in it keeps its text, to be put
 * right by hand: "jane doe@example.com" must not become somebody else's "doe@example.com".
 */
export function cleanEmail(text: string): string {
  const all = text.trim().toLowerCase();
  const parts = all.split(/[,;/\s]+/).filter(Boolean);
  return parts.length > 0 && parts.every(isEmail) ? parts[0]! : all;
}

/** Excel shows a phone kept as a number like "2,498,854,522" or "2498854522.00"; anything else stays as typed. */
const cleanPhone = (text: string): string =>
  /^[\d.,]+$/.test(text) ? text.replace(/\.0{1,2}$/, '').replace(/\D/g, '') : text;

const YES = new Set(['yes', 'y', 'true', '1', 'x', 'inhouse']);
const NO = new Set(['no', 'n', 'false', '0', 'normal']);

function readInHouse(text: string): boolean | undefined {
  const word = normaliseHeader(text);
  if (YES.has(word)) return true;
  return NO.has(word) ? false : undefined;
}

/** The drivers under the header row. `allInHouse` is the switch for the whole file; a row's own cell wins. */
export function readDriverRows(
  grid: Grid,
  headerRow: number,
  mapping: DriverMapping,
  allInHouse = false,
): DriverRow[] {
  const rows: DriverRow[] = [];
  for (let i = headerRow + 1; i < grid.length; i++) {
    const cell = (field: DriverFieldKey) => {
      const column = mapping.indexOf(field);
      return column < 0 ? '' : String(grid[i]?.[column] ?? '').trim();
    };
    if (DRIVER_FIELDS.every((f) => !cell(f.key))) continue;
    rows.push({
      sourceRow: i + 1,
      name: cell('name'),
      email: cleanEmail(cell('email')),
      phone: cleanPhone(cell('phone')),
      // "DRV-011@company" is how some systems write a login name.
      code: (cell('code').split('@')[0] ?? '').trim(),
      password: cell('password'),
      inHouse: readInHouse(cell('inHouse')) ?? (allInHouse || undefined),
    });
  }
  return rows;
}

/* -------------------------------------------------------------- judging */

export interface DriverChange {
  field: 'name' | 'phone' | 'code' | 'inHouse';
  from: string;
  to: string;
}

export type RowState =
  /** `phoneOf`: who has this phone already, under another name. */
  | { kind: 'new'; phoneOf?: string }
  /** No changes: nothing to send. */
  | { kind: 'existing'; driver: Driver; changes: DriverChange[] }
  | { kind: 'bad'; reasons: string[] };

export const EMAIL_MISSING = 'Email is missing';

/** The server's limits. */
const MAX = { name: 120, email: 160, phone: 40, code: 20 };

/** The same number with or without +1, spaces and dashes; '' when it is too short to tell people apart. */
function phoneKey(text: string): string {
  const digits = text.replace(/\D/g, '');
  return digits.length >= 7 ? digits.slice(-10) : '';
}

const nameKey = (name: string) => name.toLowerCase().replace(/\s+/g, ' ');
const samePhone = (a: string, b: string) => a === b || (phoneKey(a) !== '' && phoneKey(a) === phoneKey(b));
const kindOfDriver = (inHouse: boolean) => (inHouse ? 'In-house' : 'Normal');

function changesOf(row: DriverRow, driver: Driver): DriverChange[] {
  const changes: DriverChange[] = [];
  if (row.name !== driver.name) changes.push({ field: 'name', from: driver.name, to: row.name });
  if (row.phone && !samePhone(row.phone, driver.mobile ?? '')) {
    changes.push({ field: 'phone', from: driver.mobile ?? '', to: row.phone });
  }
  if (row.code && row.code.toLowerCase() !== (driver.code ?? '').toLowerCase()) {
    changes.push({ field: 'code', from: driver.code ?? '', to: row.code });
  }
  if (row.inHouse !== undefined && row.inHouse !== driver.inHouse) {
    changes.push({ field: 'inHouse', from: kindOfDriver(driver.inHouse), to: kindOfDriver(row.inHouse) });
  }
  return changes;
}

/**
 * What each row is: a new driver, one who is there already (found by email, else
 * External ID, else phone and name), or one somebody has to put right. A phone
 * alone is not enough: it can be shared, or handed on to the next driver. In row
 * order, because of two rows for the same person the first one counts.
 */
export function judgeRows(rows: DriverRow[], drivers: Driver[]): RowState[] {
  const byEmail = new Map<string, Driver>();
  const byCode = new Map<string, Driver>();
  const byPhone = new Map<string, Driver[]>();
  // Sign-in addresses first: no two drivers can have the same one.
  for (const d of drivers) if (d.loginEmail) byEmail.set(d.loginEmail.toLowerCase(), d);
  for (const d of drivers) {
    const email = d.email?.toLowerCase();
    if (email && !byEmail.has(email)) byEmail.set(email, d);
    if (d.code) byCode.set(d.code.toLowerCase(), d);
    const phone = phoneKey(d.mobile ?? '');
    if (phone) byPhone.set(phone, [...(byPhone.get(phone) ?? []), d]);
  }
  /** Which row was the first with an email, External ID or driver. */
  const seen = new Map<string, number>();

  return rows.map((row): RowState => {
    const reasons: string[] = [];
    const withEmail = byEmail.get(row.email);
    const withCode = byCode.get(row.code.toLowerCase());
    let driver = withEmail ?? withCode;
    let phoneOf = '';
    if (withEmail && withCode && withEmail !== withCode) {
      reasons.push(`The email belongs to ${withEmail.name}, the External ID to ${withCode.name}`);
    } else if (!driver) {
      const withPhone = byPhone.get(phoneKey(row.phone)) ?? [];
      const sameName = withPhone.filter((d) => nameKey(d.name) === nameKey(row.name));
      phoneOf = withPhone.map((d) => d.name).join(', ');
      if (sameName.length > 1) reasons.push(`The phone belongs to several drivers: ${phoneOf}`);
      else driver = sameName[0];
    }

    if (!row.name) reasons.push('Name is missing');
    if (row.name.length > MAX.name) reasons.push(`Name is longer than ${MAX.name} characters`);
    if (row.phone.length > MAX.phone) reasons.push(`Phone is longer than ${MAX.phone} characters`);
    if (row.code.length > MAX.code) reasons.push(`External ID is longer than ${MAX.code} characters`);
    // Neither is ever sent for a driver who is there already.
    if (!driver) {
      if (!row.email) reasons.push(EMAIL_MISSING);
      else if (!isEmail(row.email)) reasons.push('Email is not valid');
      else if (row.email.length > MAX.email) reasons.push(`Email is longer than ${MAX.email} characters`);
      if (row.password && (row.password.length < 8 || row.password.length > 72)) {
        reasons.push('Password must be 8 to 72 characters');
      }
    }

    let same: string | null = null;
    for (const [what, value] of [
      ['email', isEmail(row.email) ? row.email : ''],
      ['External ID', row.code.toLowerCase()],
      ['driver', driver?.id ?? ''],
    ]) {
      if (!value) continue;
      const first = seen.get(`${what}:${value}`);
      if (first === undefined) seen.set(`${what}:${value}`, row.sourceRow);
      else same ??= `Same ${what} as row ${first}`;
    }
    if (same) reasons.push(same);

    if (reasons.length) return { kind: 'bad', reasons };
    if (driver) return { kind: 'existing', driver, changes: changesOf(row, driver) };
    return phoneOf ? { kind: 'new', phoneOf } : { kind: 'new' };
  });
}

/* -------------------------------------------------------------- sending */

/** What is sent for a row: a whole new driver, or only what changes on one who is there already. */
export function toPayload(row: DriverRow, state: RowState): ImportDriverRow {
  if (state.kind === 'existing') {
    const changed = new Set(state.changes.map((c) => c.field));
    return {
      updateId: state.driver.id,
      ...(changed.has('name') ? { name: row.name } : {}),
      ...(changed.has('phone') ? { mobile: row.phone } : {}),
      ...(changed.has('code') ? { code: row.code } : {}),
      ...(changed.has('inHouse') ? { inHouse: row.inHouse } : {}),
    };
  }
  return {
    name: row.name,
    email: row.email,
    ...(row.phone ? { mobile: row.phone } : {}),
    ...(row.code ? { code: row.code } : {}),
    ...(row.password ? { password: row.password } : {}),
    ...(row.inHouse === undefined ? {} : { inHouse: row.inHouse }),
  };
}

export type DriverOutcome =
  | { kind: 'added'; id: string }
  | { kind: 'updated' }
  | { kind: 'skipped' }
  /** Refused or never sent: nothing was saved. */
  | { kind: 'failed'; message: string }
  /**
   * No clear answer: it may be saved. What was sent is kept, to look for it in the drivers list.
   * `driverId`: the driver is there but the login is not, because the server makes the logins last.
   */
  | { kind: 'unknown'; payload: ImportDriverRow; driverId?: string };

export const isDone = (o: DriverOutcome | undefined): boolean =>
  o !== undefined && o.kind !== 'failed' && o.kind !== 'unknown';

/** A row without a clear answer counts as saved once the drivers list shows what was sent. */
export function settle(outcome: DriverOutcome, drivers: Driver[]): DriverOutcome {
  if (outcome.kind !== 'unknown') return outcome;
  const sent = outcome.payload;
  if ('updateId' in sent) {
    const d = drivers.find((x) => x.id === sent.updateId);
    const saved =
      d !== undefined &&
      (sent.name === undefined || sent.name === d.name) &&
      (sent.mobile === undefined || sent.mobile === d.mobile) &&
      (sent.code === undefined || sent.code === d.code) &&
      (sent.inHouse === undefined || sent.inHouse === d.inHouse);
    return saved ? { kind: 'updated' } : outcome;
  }
  const added = drivers.find((d) => d.loginEmail?.toLowerCase() === sent.email);
  if (added) return { kind: 'added', id: added.id };
  const half = drivers.find((d) => !d.loginEmail && d.email?.toLowerCase() === sent.email);
  return { kind: 'unknown', payload: sent, ...(half ? { driverId: half.id } : {}) };
}

/* -------------------------------------------------------------- wording */

/** The button: "Add 6, update 2". */
export function importLabel(adds: number, updates: number): string {
  const parts = [adds && `Add ${adds}`, updates && `${adds ? 'update' : 'Update'} ${updates}`].filter(Boolean);
  return parts.join(', ') || 'Nothing to import';
}

export function defaultPasswordNote(count: number): string {
  return `${count} new ${count === 1 ? 'driver' : 'drivers'} will get the default password test1234. Change it later with Set password.`;
}

/** "6 added · 2 updated · 1 skipped". */
export function resultLine(outcomes: (DriverOutcome | undefined)[]): string {
  const count = (kind: DriverOutcome['kind']) => outcomes.filter((o) => o?.kind === kind).length;
  return `${count('added')} added · ${count('updated')} updated · ${count('skipped')} skipped`;
}
