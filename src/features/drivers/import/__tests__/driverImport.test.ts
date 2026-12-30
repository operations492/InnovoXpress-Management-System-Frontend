import { describe, expect, it } from 'vitest';
import type { Driver } from '@/domain/driver';
import { autoMatch, findHeaderRow } from '@/features/tasks/import/parseSheet';
import {
  DRIVER_FIELDS,
  DRIVER_TEMPLATE,
  cleanEmail,
  defaultPasswordNote,
  driverFieldFor,
  importLabel,
  judgeRows,
  readDriverRows,
  resultLine,
  settle,
  toPayload,
} from '../driverImport';
import type { DriverMapping, DriverRow } from '../driverImport';

const driver = (id: string, over: Partial<Driver> = {}): Driver => ({
  id,
  name: `Driver ${id}`,
  code: null,
  mobile: null,
  active: true,
  activeLoad: 0,
  email: null,
  onShift: false,
  shiftStartedAt: null,
  shiftEndedAt: null,
  photoUrl: null,
  loginEmail: null,
  inHouse: false,
  defaultPassword: false,
  ...over,
});

const row = (over: Partial<DriverRow> = {}): DriverRow => ({
  sourceRow: 2,
  name: 'Nadia Stone',
  email: 'nadia@example.com',
  phone: '',
  code: '',
  password: '',
  inHouse: undefined,
  ...over,
});

const judge = (r: Partial<DriverRow>, ...drivers: Driver[]) => judgeRows([row(r)], drivers)[0]!;

/** One cell of a file that has this column only. */
const read = (field: DriverMapping[number], cell: string, allInHouse = false) =>
  readDriverRows([['Header', 'Name'], [cell, 'Nadia Stone']], 0, [field, 'name'], allInHouse)[0]!;

describe('the columns', () => {
  it('recognises the headers of the list this was made for', () => {
    const grid = [
      ['Drivers', '', '', ''],
      ['Display Name', 'Login Name', 'Mobile Number', 'Email Address'],
      ['Nadia Stone', 'nadia@company', '2495550122', 'nadia@example.com'],
    ];
    expect(findHeaderRow(grid, 15, driverFieldFor)).toBe(1);
    expect(autoMatch(grid[1]!, driverFieldFor)).toEqual(['name', 'code', 'phone', 'email']);
  });

  it('gives every field its own names', () => {
    const all = DRIVER_FIELDS.flatMap((f) => f.synonyms);
    expect(new Set(all).size).toBe(all.length);
  });

  it('reads its own template', () => {
    expect(autoMatch(DRIVER_TEMPLATE.headers, driverFieldFor)).toEqual(DRIVER_FIELDS.map((f) => f.key));
    expect(DRIVER_TEMPLATE.example).toHaveLength(DRIVER_TEMPLATE.headers.length);
  });

  it('keeps passwords off the Match step', () => {
    expect(DRIVER_FIELDS.filter((f) => f.secret).map((f) => f.key)).toEqual(['password']);
    for (const header of ['App Password', 'Login password', 'Default Password', 'Temporary Password']) {
      expect(driverFieldFor(header)).toBe('password');
    }
  });
});

describe('reading a row', () => {
  it('reads every field, and the External ID without what follows the @', () => {
    const grid = [
      ['Display Name', 'Login Name', 'Mobile Number', 'Email Address'],
      [' Nadia Stone ', 'DRV-011@company', '2495550122', 'Nadia@Example.com'],
    ];
    expect(readDriverRows(grid, 0, ['name', 'code', 'phone', 'email'])).toEqual([
      row({ code: 'DRV-011', phone: '2495550122' }),
    ]);
  });

  it('skips a row with nothing in the chosen columns, and keeps the sheet row numbers', () => {
    const grid = [
      ['No', 'Name', 'Email'],
      ['1', 'Nadia Stone', 'nadia@example.com'],
      ['2', '', ''],
      ['', '', ''],
      ['3', '', 'omar@example.com'],
    ];
    expect(readDriverRows(grid, 0, [null, 'name', 'email']).map((r) => r.sourceRow)).toEqual([2, 5]);
  });

  it.each([
    ['nadia@example.com, office@example.com', 'nadia@example.com'],
    ['nadia@example.com;office@example.com', 'nadia@example.com'],
    ['Nadia@Example.com / office@example.com', 'nadia@example.com'],
    ['nadia@example.com office@example.com', 'nadia@example.com'],
    ['nadia@example.com,', 'nadia@example.com'],
    // Kept as it is, to be put right by hand: a part of a mistyped address can be someone else's.
    ['nadia stone@example.com', 'nadia stone@example.com'],
    ['nadia@example', 'nadia@example'],
    ['', ''],
  ])('takes the first email of "%s"', (cell, email) => {
    expect(cleanEmail(cell)).toBe(email);
  });

  it.each([
    ['2495550122', '2495550122'],
    ['2,495,550,122', '2495550122'],
    ['249.555.0122', '2495550122'],
    ['2495550122.00', '2495550122'],
    ['+1 (249) 555-0122', '+1 (249) 555-0122'],
  ])('reads the phone %s', (cell, phone) => {
    expect(read('phone', cell).phone).toBe(phone);
  });

  it.each(['Yes', 'y', 'TRUE', '1', 'x', 'In-house'])('reads %s as in-house', (cell) => {
    expect(read('inHouse', cell).inHouse).toBe(true);
  });

  it.each(['No', 'n', 'FALSE', '0', 'Normal'])('reads %s as normal', (cell) => {
    expect(read('inHouse', cell).inHouse).toBe(false);
    // The row's own cell wins over the switch for the whole file.
    expect(read('inHouse', cell, true).inHouse).toBe(false);
  });

  it('gives a row that does not say the switch of the whole file', () => {
    expect(read('inHouse', '').inHouse).toBeUndefined();
    expect(read('inHouse', '', true).inHouse).toBe(true);
  });
});

describe('who is there already', () => {
  const ANA = driver('a', { name: 'Ana Reyes', loginEmail: 'ana@example.com', code: 'DRV-001', mobile: '+1 416 555 0101' });
  const BEN = driver('b', { name: 'Ben Cole', email: 'ben@example.com', code: 'DRV-002', mobile: '416-555-0102' });
  const same = { kind: 'existing', changes: [] };

  it('finds a driver by sign-in email, own email, External ID or phone', () => {
    expect(judge({ name: 'Ana Reyes', email: 'ana@example.com' }, ANA, BEN)).toMatchObject({ ...same, driver: ANA });
    expect(judge({ name: 'Ben Cole', email: 'ben@example.com' }, ANA, BEN)).toMatchObject({ ...same, driver: BEN });
    expect(judge({ name: 'Ana Reyes', email: '', code: 'drv-001' }, ANA, BEN)).toMatchObject({ ...same, driver: ANA });
    expect(judge({ name: 'Ben Cole', email: '', phone: '14165550102' }, ANA, BEN)).toMatchObject({ ...same, driver: BEN });
  });

  it('finds an inactive driver too', () => {
    const gone = driver('g', { loginEmail: 'gone@example.com', active: false });
    expect(judge({ email: 'gone@example.com' }, gone).kind).toBe('existing');
  });

  it('does not match on a phone that is too short', () => {
    expect(judge({ phone: '0101' }, driver('s', { mobile: '0101' })).kind).toBe('new');
  });

  it('asks when the email and the External ID are two different drivers', () => {
    expect(judge({ email: 'ana@example.com', code: 'DRV-002' }, ANA, BEN)).toEqual({
      kind: 'bad',
      reasons: ['The email belongs to Ana Reyes, the External ID to Ben Cole'],
    });
  });

  it('takes a phone alone for the same driver only when the name is the same, and says whose it is', () => {
    const phone = '4165550101';
    expect(judge({ name: 'ana  reyes', phone }, ANA, BEN)).toMatchObject({ kind: 'existing', driver: ANA });
    expect(judge({ phone }, ANA, BEN)).toEqual({ kind: 'new', phoneOf: 'Ana Reyes' });
    expect(judge({ phone }, ANA, { ...BEN, mobile: phone })).toEqual({ kind: 'new', phoneOf: 'Ana Reyes, Ben Cole' });
    // Their own email or External ID counts whatever the name is.
    expect(judge({ email: 'ana@example.com', phone }, ANA)).toMatchObject({ kind: 'existing', driver: ANA });
  });

  it('asks when several drivers have both the phone and the name', () => {
    const shared = [ANA, { ...BEN, name: 'Ana Reyes', mobile: '4165550101' }];
    expect(judge({ name: 'Ana Reyes', phone: '4165550101' }, ...shared)).toEqual({
      kind: 'bad',
      reasons: ['The phone belongs to several drivers: Ana Reyes, Ana Reyes'],
    });
    // The email says which one.
    expect(judge({ email: 'ana@example.com', phone: '4165550101' }, ...shared)).toMatchObject({ driver: ANA });
  });

  it('lists what would change, and nothing the file leaves blank', () => {
    const state = judge(
      { name: 'Ana M. Reyes', email: 'ana@example.com', phone: '4165550199', code: 'A-7', password: 'short', inHouse: true },
      ANA,
    );
    expect(state).toEqual({
      kind: 'existing',
      driver: ANA,
      changes: [
        { field: 'name', from: 'Ana Reyes', to: 'Ana M. Reyes' },
        { field: 'phone', from: '+1 416 555 0101', to: '4165550199' },
        { field: 'code', from: 'DRV-001', to: 'A-7' },
        { field: 'inHouse', from: 'Normal', to: 'In-house' },
      ],
    });
    // The same phone written another way, and the same ID in small letters, are no change.
    expect(judge({ name: 'Ana Reyes', email: 'ana@example.com', phone: '4165550101', code: 'drv-001' }, ANA)).toMatchObject(same);
    expect(judge({ name: 'Ana Reyes', email: 'ana@example.com' }, ANA)).toMatchObject(same);
  });
});

describe('a row that needs fixing', () => {
  it.each<[string, Partial<DriverRow>, string]>([
    ['no name', { name: '' }, 'Name is missing'],
    ['no email', { email: '' }, 'Email is missing'],
    ['a broken email', { email: 'nadia@example' }, 'Email is not valid'],
    ['a long name', { name: 'n'.repeat(121) }, 'Name is longer than 120 characters'],
    ['a long phone', { phone: '1'.repeat(41) }, 'Phone is longer than 40 characters'],
    ['a long External ID', { code: 'c'.repeat(21) }, 'External ID is longer than 20 characters'],
    ['a short password', { password: 'seven77' }, 'Password must be 8 to 72 characters'],
    ['a long password', { password: 'p'.repeat(73) }, 'Password must be 8 to 72 characters'],
  ])('%s', (_what, over, reason) => {
    expect(judge(over)).toEqual({ kind: 'bad', reasons: [reason] });
  });

  it('needs no email from a driver who is there already', () => {
    expect(judge({ email: '', code: 'D1' }, driver('a', { code: 'D1' })).kind).toBe('existing');
  });

  it('names the earlier row with the same email, External ID or driver', () => {
    const states = judgeRows(
      [
        row({ sourceRow: 2, code: 'D1' }),
        row({ sourceRow: 3 }),
        row({ sourceRow: 4, email: 'other@example.com', code: 'd1' }),
        row({ sourceRow: 5, email: 'ana@example.com' }),
        row({ sourceRow: 6, name: 'Driver a', email: '', phone: '4165550101' }),
        // Two rows without an email are not the same person.
        row({ sourceRow: 7, email: '' }),
        row({ sourceRow: 8, email: '' }),
      ],
      [driver('a', { loginEmail: 'ana@example.com', mobile: '4165550101' })],
    );
    expect(states.map((s) => (s.kind === 'bad' ? s.reasons : s.kind))).toEqual([
      'new',
      ['Same email as row 2'],
      ['Same External ID as row 2'],
      'existing',
      ['Same driver as row 5'],
      ['Email is missing'],
      ['Email is missing'],
    ]);
  });
});

describe('what is sent', () => {
  it('sends a new driver with only what the file gives', () => {
    expect(toPayload(row(), { kind: 'new' })).toEqual({ name: 'Nadia Stone', email: 'nadia@example.com' });
    expect(
      toPayload(row({ phone: '2495550122', code: 'D9', password: 'longenough', inHouse: false }), { kind: 'new' }),
    ).toEqual({
      name: 'Nadia Stone',
      email: 'nadia@example.com',
      mobile: '2495550122',
      code: 'D9',
      password: 'longenough',
      inHouse: false,
    });
  });

  it('sends only the changed fields of an existing one, never the email or the password', () => {
    const ana = driver('a', { name: 'Ana Reyes', code: 'D1', mobile: '4165550101' });
    const r = row({ name: 'Ana Reyes', email: 'new@example.com', code: 'D1', phone: '4165550199', password: 'longenough' });
    expect(toPayload(r, judgeRows([r], [ana])[0]!)).toEqual({ updateId: 'a', mobile: '4165550199' });
  });
});

describe('a row without a clear answer', () => {
  const added = { kind: 'unknown', payload: { name: 'Nadia Stone', email: 'nadia@example.com' } } as const;
  const updated = { kind: 'unknown', payload: { updateId: 'a', mobile: '4165550199' } } as const;

  it('counts as saved once the list shows it', () => {
    expect(settle(added, [driver('n', { loginEmail: 'nadia@example.com' })])).toEqual({ kind: 'added', id: 'n' });
    expect(settle(updated, [driver('a', { mobile: '4165550199' })])).toEqual({ kind: 'updated' });
  });

  it('stays open while the list does not', () => {
    expect(settle(added, [driver('a')])).toEqual(added);
    // The server makes the logins last.
    expect(settle(added, [driver('n', { email: 'nadia@example.com' })])).toEqual({ ...added, driverId: 'n' });
    expect(settle(updated, [driver('a', { mobile: '4165550101' })])).toBe(updated);
  });
});

describe('the wording', () => {
  it('says on the button what will happen', () => {
    expect(importLabel(6, 2)).toBe('Add 6, update 2');
    expect(importLabel(6, 0)).toBe('Add 6');
    expect(importLabel(0, 2)).toBe('Update 2');
    expect(importLabel(0, 0)).toBe('Nothing to import');
  });

  it('warns about the default password', () => {
    expect(defaultPasswordNote(6)).toBe(
      '6 new drivers will get the default password test1234. Change it later with Set password.',
    );
    expect(defaultPasswordNote(1)).toMatch(/^1 new driver will/);
  });

  it('adds up what was saved', () => {
    const rows = [{ kind: 'added', id: 'n' }, { kind: 'updated' }, { kind: 'skipped' }] as const;
    expect(resultLine([...rows, { kind: 'failed', message: 'No' }, undefined])).toBe('1 added · 1 updated · 1 skipped');
  });
});
