/**
 * The only file in the import feature that touches SheetJS. It is imported lazily so the parser
 * (several hundred KB) stays out of the main bundle until someone actually opens an import.
 */
import type { CellObject } from 'xlsx';
import type { SheetCells } from './parseSheet';
import { TEMPLATE_EXAMPLE_ROW, TEMPLATE_HEADERS } from './importFields';
import { excelTimeText } from './importTimes';

export const ACCEPTED_FILE_TYPES = '.xlsx,.xls,.csv,.txt';

/** .xlsx / .xlsb / .ods are zip files ("PK"), .xls is an OLE file. Anything else is text. */
function isWorkbook(data: ArrayBuffer): boolean {
  const [a, b] = new Uint8Array(data);
  return (a === 0x50 && b === 0x4b) || (a === 0xd0 && b === 0xcf);
}

/**
 * The first sheet of an Excel or CSV file as a grid of trimmed strings, exactly as the cells display
 * (`raw: false`), blank rows kept so row numbers match the spreadsheet the operator is looking at.
 *
 * What displays as "12/11/26" is exact when it is a real date cell, so those come back beside the grid.
 * Only for a real workbook: in a CSV everything is text, and SheetJS would silently read that as 11 December.
 * So does a formula's error ("#N/A"), which SheetJS shows as an empty cell.
 */
export async function readSheetFile(file: File): Promise<SheetCells> {
  const XLSX = await import('xlsx');
  const data = await file.arrayBuffer();
  const wb = XLSX.read(data, { type: 'array', cellDates: true });
  const first = wb.SheetNames[0];
  const ws = first === undefined ? undefined : wb.Sheets[first];
  if (!ws) throw new Error('This file has no sheets to read.');

  const layout = { header: 1 as const, defval: '', blankrows: true };
  const shown = XLSX.utils.sheet_to_json<unknown[]>(ws, { ...layout, raw: false });
  const grid = shown.map((row) => (Array.isArray(row) ? row : []).map((cell) => String(cell ?? '').trim()));

  const from = XLSX.utils.decode_range(ws['!ref'] ?? 'A1').s;
  const errorAt = (r: number, c: number): string => {
    const cell = ws[XLSX.utils.encode_cell({ r: from.r + r, c: from.c + c })] as CellObject | undefined;
    return cell?.t === 'e' ? (cell.w ?? '#ERROR!') : '';
  };
  if (!isWorkbook(data)) return { grid, exact: grid.map((row, r) => row.map((_, c) => errorAt(r, c))) };

  // `UTC`: a date's UTC fields are the clock the cell shows, whatever zone this computer is set to.
  const values = XLSX.utils.sheet_to_json<unknown[]>(ws, { ...layout, raw: true, UTC: true });
  const exact = values.map((row, r) =>
    row.map((cell, c) => (cell instanceof Date ? excelTimeText(cell) : errorAt(r, c))),
  );
  values.forEach((row, r) =>
    row.forEach((cell, c) => {
      // Excel shows a number of 12 digits or more as 7.94612E+11, which would be saved as the waybill. It keeps
      // only 15: anything longer has already lost its last digits, so it stays as shown and stops the row.
      if (typeof cell === 'number' && Number.isInteger(cell) && Math.abs(cell) < 1e15 && /E\+/i.test(grid[r]?.[c] ?? '')) {
        grid[r]![c] = String(cell);
      }
    }),
  );
  return { grid, exact };
}

export interface ImportTemplate {
  headers: string[];
  /** One value per header. */
  example: string[];
  /** The sheet's name. */
  sheet: string;
  file: string;
}

const ORDER_TEMPLATE: ImportTemplate = {
  headers: TEMPLATE_HEADERS,
  example: TEMPLATE_EXAMPLE_ROW,
  sheet: 'Orders',
  file: 'innovo-import-template.xlsx',
};

/** Download a blank import template with the example row filled in. The orders' one unless told otherwise. */
export async function downloadTemplate(t: ImportTemplate = ORDER_TEMPLATE): Promise<void> {
  const XLSX = await import('xlsx');
  // Numbers go in as numbers, so Excel does not flag the example's Pieces and Weight as text.
  const example = t.example.map((v) => (/^\d+(?:\.\d+)?$/.test(v) ? Number(v) : v));
  const ws = XLSX.utils.aoa_to_sheet([t.headers, example]);
  ws['!cols'] = t.headers.map((h, i) => ({
    wch: Math.max(12, h.length + 2, String(t.example[i] ?? '').length + 2),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, t.sheet);
  XLSX.writeFile(wb, t.file);
}
