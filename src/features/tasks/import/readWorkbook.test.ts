import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import { TEMPLATE_HEADERS } from './importFields';
import { resolveRowTimes } from './importTimes';
import { autoMatch, extractRows, findHeaderRow, validateRow } from './parseSheet';
import { downloadTemplate, readSheetFile } from './readWorkbook';

type BookType = 'xlsx' | 'biff8' | 'csv';

/** 46367 is 11 December 2026. Written as serials, so no computer's time zone is involved. */
function file(bookType: BookType, date1904 = false): File {
  const ws: XLSX.WorkSheet = {
    A1: { t: 's', v: 'Deliver by' },
    B1: { t: 's', v: 'Ready' },
    C1: { t: 's', v: 'Waybill' },
    A2: { t: 'n', v: 46367 + 11 / 24, z: 'm/d/yy h:mm' },
    B2: { t: 'n', v: 10 / 24, z: 'h:mm' },
    C2: { t: 'n', v: 794612345678 },
    A3: { t: 's', v: '12/11/26' },
    B3: { t: 's', v: '2:30 PM' },
    C3: { t: 's', v: '0079461' },
    '!ref': 'A1:C3',
  };
  return saved(ws, bookType, date1904);
}

function saved(ws: XLSX.WorkSheet, bookType: BookType, date1904 = false): File {
  const wb = XLSX.utils.book_new();
  if (date1904) wb.Workbook = { WBProps: { date1904 } };
  XLSX.utils.book_append_sheet(wb, ws, 'S');
  return holding(XLSX.write(wb, { type: 'array', bookType }) as ArrayBuffer);
}

/** jsdom's File has no `arrayBuffer`. */
const holding = (data: ArrayBuffer) => ({ name: 'x', arrayBuffer: async () => data }) as unknown as File;

describe.each([
  ['America/Toronto', 300],
  ['Asia/Karachi', -300],
])('readSheetFile on a computer set to %s', (tz, offset) => {
  beforeEach(() => {
    vi.stubEnv('TZ', tz);
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(offset);
  });
  afterEach(() => vi.unstubAllEnvs());

  it.each(['xlsx', 'biff8'] as const)('%s: a real date or time cell is exact, however it displays', async (type) => {
    const { grid, exact } = await readSheetFile(file(type));
    expect(grid[1]).toEqual(['12/11/26 11:00', '10:00', '794612345678']);
    expect(exact[1]).toEqual(['2026-12-11 11:00', '10:00', '']);
  });

  it('a workbook that counts from 1904 (old Excel for Mac) reads the same', async () => {
    const { exact } = await readSheetFile(file('xlsx', true));
    // The same serials are four years and a day later there.
    expect(exact[1]).toEqual(['2030-12-12 11:00', '10:00', '']);
  });

  it('what was typed as text stays as typed, and is never exact', async () => {
    const { grid, exact } = await readSheetFile(file('xlsx'));
    expect(grid[2]).toEqual(['12/11/26', '2:30 PM', '0079461']);
    expect(exact[2]).toEqual(['', '', '']);
  });

  it('csv: every date is only text', async () => {
    const { grid, exact } = await readSheetFile(file('csv'));
    expect(grid[2]).toEqual(['12/11/26', '2:30 PM', '0079461']);
    expect(exact.flat().filter(Boolean)).toEqual([]);
  });

  it.each(['xlsx', 'biff8'] as const)('%s: an end-of-day cell stays on its day', async (type) => {
    const ws: XLSX.WorkSheet = {
      A1: { t: 'n', v: 46367 + 86399 / 86400, z: 'yyyy-mm-dd hh:mm:ss' },
      A2: { t: 'n', v: 86399 / 86400, z: 'h:mm:ss' },
      '!ref': 'A1:A2',
    };
    expect((await readSheetFile(saved(ws, type))).exact).toEqual([['2026-12-11 23:59'], ['23:59']]);
  });
});

describe('a cell that holds an error', () => {
  /** The table starts at B3, so a cell's place in the grid is not its place in the sheet. */
  const broken = (): XLSX.WorkSheet => ({
    B3: { t: 's', v: 'Service level' },
    C3: { t: 's', v: 'Phone' },
    D3: { t: 's', v: 'Deliver by' },
    B4: { t: 'e', v: 0x2a, w: '#N/A' },
    C4: { t: 'e', v: 0x17, w: '#REF!' },
    D4: { t: 'e', v: 0x0f, w: '#VALUE!' },
    '!ref': 'B3:D4',
  });

  it.each(['xlsx', 'biff8', 'csv'] as const)('%s: is empty as shown, and named in `exact`', async (type) => {
    const { grid, exact } = await readSheetFile(saved(broken(), type));
    const at = grid.findIndex((r) => r.includes('Service level')) + 1;
    expect(grid[at]!.join('')).toBe('');
    expect(exact[at]!.filter(Boolean)).toEqual(['#N/A', '#REF!', '#VALUE!']);
    expect(exact[at]!.indexOf('#N/A')).toBe(grid[at - 1]!.indexOf('Service level'));
  });
});

describe('long numbers', () => {
  it('come back whole up to the 15 digits Excel keeps, and never with digits it made up', async () => {
    const ws: XLSX.WorkSheet = {
      A1: { t: 'n', v: 794612345678901 },
      // What Excel stores when 7023210039414604 is typed in.
      A2: { t: 'n', v: 7023210039414600 },
      '!ref': 'A1:A2',
    };
    const { grid } = await readSheetFile(saved(ws, 'xlsx'));
    expect(grid[0]).toEqual(['794612345678901']);
    expect(grid[1]![0]).toMatch(/^7\.02321E\+15$/);
  });
});

describe('the template', () => {
  it('has the five new columns, and its own example comes back as one good row', async () => {
    let saved: Blob | undefined;
    // jsdom has neither; the browser's download goes through them.
    Object.assign(URL, { createObjectURL: (b: Blob) => ((saved = b), 'blob:x'), revokeObjectURL: () => {} });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    await downloadTemplate();
    click.mockRestore();

    const data = await new Promise<ArrayBuffer>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(saved!);
    });
    const { grid, exact } = await readSheetFile(holding(data));
    expect(grid[0]).toEqual(TEMPLATE_HEADERS);
    expect(grid[0]!.slice(-5)).toEqual(['Pickup after', 'Pickup before', 'Deliver after', 'Deliver before', 'Service level']);

    const [row, ...others] = extractRows(grid, findHeaderRow(grid), autoMatch(grid[0]!), exact);
    expect(others).toEqual([]);
    // No level in the example, so it takes the one picked for the file.
    expect(row!.values).toMatchObject({ externalId: 'PO-1001', pickupAfter: '09:00', deliverBefore: '17:00' });
    expect(row!.values.serviceLevel).toBeUndefined();
    expect(validateRow(row!, null, [])).toEqual([]);
    expect(resolveRowTimes(row!.values, '2026-12-24').instants).toEqual({
      pickupAfter: '2026-12-24T14:00:00.000Z',
      pickupBefore: '2026-12-24T17:00:00.000Z',
      deliverAfter: '2026-12-24T17:00:00.000Z',
      deliverBefore: '2026-12-24T22:00:00.000Z',
    });
  });
});
