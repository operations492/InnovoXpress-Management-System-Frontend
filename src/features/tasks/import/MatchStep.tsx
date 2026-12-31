/**
 * Step 2 — which column feeds which field. One row per named column; a field
 * can feed from one column only (choosing it here clears it elsewhere).
 */
import { Select } from '@/ui';
import type { SelectOption } from '@/ui';
import { cn } from '@/lib/utils';
import type { ImportField } from './importFields';
import type { Grid } from './parseSheet';

/** 0 → "A", 25 → "Z", 26 → "AA". */
function columnLetter(index: number): string {
  let s = '';
  let n = index + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const cell = (row: string[] | undefined, i: number) => String(row?.[i] ?? '').trim();

interface Props<K extends string> {
  /** What a column can feed: the fields of an order, or of a driver. */
  fields: ReadonlyArray<ImportField<K>>;
  grid: Grid;
  headerRow: number;
  mapping: (K | null)[];
  onChange: (column: number, field: K | null) => void;
}

export function MatchStep<K extends string>({ fields, grid, headerRow, mapping, onChange }: Props<K>) {
  const headers = grid[headerRow] ?? [];
  const columns = headers.map((h, i) => ({ header: String(h ?? '').trim(), i })).filter((c) => c.header !== '');
  const body = grid.slice(headerRow + 1);

  const samplesFor = (i: number): string[] => {
    const out: string[] = [];
    for (const row of body) {
      const v = cell(row, i);
      if (v) out.push(v);
      if (out.length === 2) break;
    }
    return out;
  };

  const usedBy = new Map<K, number>();
  mapping.forEach((k, i) => {
    if (k) usedBy.set(k, i);
  });

  const optionsFor = (col: number): SelectOption[] => [
    { value: '', label: "Don't import" },
    ...fields.map((f) => {
      const other = usedBy.get(f.key);
      const elsewhere = other !== undefined && other !== col ? ` (now column ${columnLetter(other)})` : '';
      return { value: f.key, label: `${f.label}${f.required ? ' *' : ''}${elsewhere}` };
    }),
  ];

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Tell us what each column holds. Fields marked * are required; columns set to “Don&apos;t import” are ignored.
      </p>
      <div className="max-h-[56vh] overflow-auto rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="sticky top-0 z-[1] bg-table-strip text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-12 px-3 py-2 font-medium">Col</th>
              <th className="px-3 py-2 font-medium">Column in your file</th>
              <th className="px-3 py-2 font-medium">Sample values</th>
              <th className="w-[280px] px-3 py-2 font-medium">Import as</th>
            </tr>
          </thead>
          <tbody>
            {columns.map(({ header, i }) => {
              const field = mapping[i] ?? null;
              // A password is never shown, not even in the hover text.
              const secret = fields.some((f) => f.secret && f.key === field);
              const samples = samplesFor(i).map((s) => (secret ? '••••••••' : s));
              return (
                <tr key={i} className={cn('border-t border-border', field ? '' : 'text-muted-foreground')}>
                  <td className="px-3 py-2 font-mono text-xs">{columnLetter(i)}</td>
                  <td className="px-3 py-2">
                    <span className={cn('break-words', field && 'font-medium text-foreground')}>{header}</span>
                  </td>
                  <td className="max-w-[320px] px-3 py-2 text-xs text-muted-foreground">
                    {samples.length ? (
                      samples.map((s, n) => (
                        <span key={n} className="block truncate" title={s}>
                          {s}
                        </span>
                      ))
                    ) : (
                      <span className="italic">empty</span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Select
                      aria-label={`Import column ${columnLetter(i)} as`}
                      options={optionsFor(i)}
                      value={field ?? ''}
                      onChange={(e) => onChange(i, (e.target.value || null) as K | null)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
