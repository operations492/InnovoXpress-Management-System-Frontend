import type { ReactNode } from 'react';
import type { ColumnDef } from '@/ui';
import { cn } from '@/lib/utils';
import type { ShiftDto } from '@/lib/api';
import { ShiftPill } from './ShiftParts';
import { statusStyle } from './look';

interface ShiftListProps {
  columns: ColumnDef<ShiftDto>[];
  rows: ShiftDto[];
  emptyText: string;
  selectedId: string | null;
  onSelect: (shift: ShiftDto) => void;
}

const CELL = 'overflow-hidden text-ellipsis whitespace-nowrap px-1.5';
const alignOf = (c: ColumnDef<ShiftDto>) =>
  c.align === 'center' ? 'text-center' : c.align === 'right' ? 'text-right' : 'text-left';

/**
 * The look of the orders table. A row can be reached with Tab, and Enter opens it. The
 * header stays while the rows scroll under it, so the box that scrolls must be its parent.
 */
export function ShiftTable({ columns, rows, emptyText, selectedId, onSelect }: ShiftListProps) {
  return (
    <table className="w-full min-w-[880px] table-fixed border-separate border-spacing-0 text-sm text-foreground tabular-nums">
      <thead className="sticky top-0 z-[2]">
        <tr className="[&>th]:h-9 [&>th]:bg-table-head [&>th]:font-semibold [&>th:first-child]:pl-4">
          {columns.map((c) => (
            <th key={c.key} scope="col" style={{ width: c.width }} className={cn(CELL, alignOf(c))}>
              {c.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 && (
          <tr>
            <td colSpan={columns.length} className="h-24 text-center text-muted-foreground">
              {emptyText}
            </td>
          </tr>
        )}
        {rows.map((s) => (
          <tr
            key={s.id}
            tabIndex={0}
            aria-current={s.id === selectedId || undefined}
            style={statusStyle(s.status)}
            className={cn(
              'cursor-pointer -outline-offset-2 outline-ring focus-visible:outline-2',
              '[&>td]:h-12 [&>td]:border-b [&>td]:border-row-line',
              '[&>td:first-child]:pl-4 [&>td:first-child]:shadow-[inset_4px_0_0_var(--row-status)]',
              s.id === selectedId ? 'bg-primary-soft hover:bg-row-picked-hover' : 'hover:bg-soft',
            )}
            onClick={() => onSelect(s)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.target === e.currentTarget) onSelect(s);
            }}
          >
            {columns.map((c) =>
              c.key === 'actions' ? (
                // Pressing a button is not opening the row.
                <td key={c.key} className="text-right" onClick={(e) => e.stopPropagation()}>
                  {c.render!(s)}
                </td>
              ) : (
                <td key={c.key} className={cn(CELL, alignOf(c))}>
                  {c.render!(s)}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CardDetail({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-20 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/** The same columns as cards, for a phone. */
export function ShiftCardList({ columns, rows, emptyText, selectedId, onSelect }: ShiftListProps) {
  if (rows.length === 0) {
    return <p className="py-10 text-center text-sm text-muted-foreground">{emptyText}</p>;
  }
  const column = (key: string) => columns.find((c) => c.key === key);
  const actions = column('actions');
  const details = columns.filter((c) => !['driver', 'status', 'actions'].includes(c.key));
  return (
    <ul className="flex flex-col gap-2">
      {rows.map((s) => (
        <li
          key={s.id}
          aria-current={s.id === selectedId || undefined}
          className="rounded-lg border bg-card p-3 text-[12.5px] tabular-nums shadow-xs"
          onClick={() => onSelect(s)}
        >
          {/* For the keyboard; its click is the card's. */}
          <button type="button" className="flex w-full items-start gap-2 text-left text-sm">
            <span className="min-w-0 flex-1">{column('driver')!.render!(s)}</span>
            <ShiftPill status={s.status} />
          </button>
          <div className="mt-2 flex flex-col gap-1">
            {details.map((c) => (
              <CardDetail key={c.key} label={c.header}>
                {c.render!(s)}
              </CardDetail>
            ))}
          </div>
          {actions && (
            <div
              className="mt-2 flex justify-end border-t pt-2"
              onClick={(e) => e.stopPropagation()}
            >
              {actions.render!(s)}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}
