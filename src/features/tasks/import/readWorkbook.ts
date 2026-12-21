/**
 * The only file in the import feature that touches SheetJS. It is imported lazily so the parser
 * (several hundred KB) stays out of the main bundle until someone actually opens an import.
 */
import type { Grid } from './parseSheet';
import { TEMPLATE_EXAMPLE_ROW, TEMPLATE_HEADERS } from './importFields';

export const ACCEPTED_FILE_TYPES = '.xlsx,.xls,.csv,.txt';

/**
 * The first sheet of an Excel or CSV file as a grid of trimmed strings, exactly as the cells display
 * (`raw: false`), blank rows kept so row numbers match the spreadsheet the operator is looking at.
 */
export async function readSheetFile(file: File): Promise<Grid> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
  const first = wb.SheetNames[0];
  const ws = first === undefined ? undefined : wb.Sheets[first];
  if (!ws) throw new Error('This file has no sheets to read.');

  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    raw: false,
    defval: '',
    blankrows: true,
  });
  return rows.map((row) => (Array.isArray(row) ? row : []).map((cell) => String(cell ?? '').trim()));
}

/** Download a blank import template with the example row filled in. */
export async function downloadTemplate(): Promise<void> {
  const XLSX = await import('xlsx');
  // Numbers go in as numbers, so Excel does not flag the example's Pieces and Weight as text.
  const example = TEMPLATE_EXAMPLE_ROW.map((v) => (/^\d+(?:\.\d+)?$/.test(v) ? Number(v) : v));
  const ws = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADERS, example]);
  ws['!cols'] = TEMPLATE_HEADERS.map((h, i) => ({
    wch: Math.max(12, h.length + 2, String(TEMPLATE_EXAMPLE_ROW[i] ?? '').length + 2),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Orders');
  XLSX.writeFile(wb, 'innovo-import-template.xlsx');
}
