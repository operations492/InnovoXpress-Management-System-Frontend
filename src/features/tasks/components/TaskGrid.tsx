import { useEffect, useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { Checkbox, Icon, IconButton } from '@/ui';
import { cn } from '@/lib/utils';
import { useMediaQuery } from '@/lib/useMediaQuery';
import { businessNow } from '@/domain/businessTime';
import { isUrgent } from '@/domain/derive';
import { statusColorVar } from '@/domain/status';
import type { Task } from '@/domain/types';
import { filterKind, filterOptions } from '../columnFilters';
import type { ColumnFilters } from '../columnFilters';
import { RowActions, buildColumns } from './taskColumns';
import type { ColumnHandlers } from './taskColumns';

export interface TaskGridProps {
  /** One page of the table. */
  rows: Task[];
  visibleKeys: string[];
  selected: string[];
  onToggleRow: (id: string) => void;
  onToggleAll: () => void;
  /** The header checkbox: it speaks for every page, not only for `rows`. */
  allChecked: boolean | 'indeterminate';
  emptyText?: string;
  handlers: ColumnHandlers;
  /** What the lists in the filter row offer the values of: the tab's orders, before that row. */
  filterRows: Task[];
  columnFilters: ColumnFilters;
  onColumnFilter: (key: string, value: string) => void;
}

const CHECK_WIDTH = 34;
const ACTIONS_WIDTH = 58;
/** Narrower than the design's own 1440px. */
const NARROW_QUERY = '(max-width: 1439px)';
/** The number with one small mark after it: what the first column keeps on a narrow screen. */
const LEAD_MIN = 180;
const PAD = 'px-[5px] max-[1439px]:px-1';
const CELL = `overflow-hidden text-ellipsis whitespace-nowrap ${PAD}`;
const FIELD =
  'block h-7 w-full min-w-0 rounded-[6px] border border-input bg-card text-xs font-normal text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30';

/** The business clock, moved on every minute: an order can become late while nobody touches the page. */
function useMinute(): Date {
  const [now, setNow] = useState(businessNow);
  useEffect(() => {
    const timer = setInterval(() => setNow(businessNow()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * The orders table on a computer: every order is one line of 48px, the strip on the left
 * edge has its status colour, and only the status is loud. Its header and filter row stay
 * while the rows scroll under them, so the scrolling box around it must be its parent.
 * Other pages use the plain `DataTable` from @/ui.
 */
export function TaskGrid({
  rows,
  visibleKeys,
  selected,
  onToggleRow,
  onToggleAll,
  allChecked,
  emptyText,
  handlers: h,
  filterRows,
  columnFilters,
  onColumnFilter,
}: TaskGridProps) {
  const now = useMinute();
  const columns = useMemo(() => buildColumns(visibleKeys, h, now), [visibleKeys, h, now]);
  const chosen = useMemo(() => new Set(selected), [selected]);
  // From 1440px every column has its share of the width. Below that each keeps what its
  // values need and the number takes the rest; with no room for that, the table scrolls.
  const narrow = useMediaQuery(NARROW_QUERY);
  const widths = columns.map((c) => (narrow ? (c.key === 'orderNo' ? LEAD_MIN : (c.tight ?? c.width)) : c.width));
  const total = widths.reduce((sum, w) => sum + w, CHECK_WIDTH + ACTIONS_WIDTH);
  const size = (width: number): CSSProperties => ({ width: narrow ? width : `${(width / total) * 100}%` });

  return (
    <table
      style={{ minWidth: total }}
      className="w-full table-fixed border-separate border-spacing-0 text-sm text-foreground"
    >
      <colgroup>
        <col style={size(CHECK_WIDTH)} />
        {columns.map((c, i) => (
          <col key={c.key} style={narrow && c.key === 'orderNo' ? undefined : size(widths[i])} />
        ))}
        <col style={size(ACTIONS_WIDTH)} />
      </colgroup>
      <thead className="sticky top-0 z-[2]">
        <tr className="[&>th]:h-9 [&>th]:bg-table-head [&>th]:font-semibold">
          <th className="pl-3.5 text-left">
            <Checkbox checked={allChecked} onChange={onToggleAll} aria-label="Select all rows" style={{ display: 'flex' }} />
          </th>
          {columns.map((c) => {
            const active = h.sortKey === c.key;
            return (
              <th
                key={c.key}
                scope="col"
                aria-sort={active ? (h.sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={CELL}
              >
                <button
                  type="button"
                  title={c.label}
                  className={cn(
                    'flex w-full cursor-pointer items-center gap-1',
                    c.align === 'center' ? 'justify-center' : 'justify-between',
                  )}
                  onClick={() => h.onSort(c.key)}
                >
                  <span className="truncate">{c.label}</span>
                  <Icon
                    name={active ? (h.sortDir === 'asc' ? 'chevronUp' : 'chevronDown') : 'sort'}
                    size={12}
                    className={cn('shrink-0', !active && 'text-muted-foreground opacity-55')}
                  />
                </button>
              </th>
            );
          })}
          <th className="text-right">
            <IconButton size="sm" title="Table settings" className="align-middle" onClick={h.onOpenTableSettings}>
              <Icon name="columns" size={16} />
            </IconButton>
          </th>
        </tr>
        <tr className="[&>th]:h-10 [&>th]:border-b [&>th]:bg-card [&>th]:font-normal">
          <th />
          {columns.map((c) => (
            <th key={c.key} className={PAD}>
              <ColumnFilter
                column={c.key}
                label={`Filter ${c.label}`}
                rows={filterRows}
                value={columnFilters[c.key] ?? ''}
                onChange={(v) => onColumnFilter(c.key, v)}
              />
            </th>
          ))}
          <th />
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={columns.length + 2} className="h-24 text-center text-muted-foreground">
              {emptyText}
            </td>
          </tr>
        ) : (
          rows.map((t) => {
            const picked = chosen.has(t.id);
            return (
              <tr
                key={t.id}
                data-state={picked ? 'selected' : undefined}
                style={{ '--row-status': statusColorVar(t.status) } as CSSProperties}
                className={cn(
                  '[&>td]:h-12 [&>td]:border-b [&>td]:border-row-line',
                  picked
                    ? 'bg-primary-soft hover:bg-row-picked-hover'
                    : isUrgent(t)
                      ? 'bg-row-attention hover:bg-row-attention-hover'
                      : 'hover:bg-soft',
                )}
              >
                <td className="pl-3.5 shadow-[inset_4px_0_0_var(--row-status)]">
                  <Checkbox
                    checked={picked}
                    onChange={() => onToggleRow(t.id)}
                    aria-label="Select row"
                    style={{ display: 'flex' }}
                  />
                </td>
                {columns.map((c) => (
                  <td
                    key={c.key}
                    title={c.title?.(t) || undefined}
                    className={cn(CELL, 'tabular-nums', c.align === 'center' && 'text-center')}
                  >
                    {c.render(t)}
                  </td>
                ))}
                <td className="text-right">
                  <RowActions task={t} h={h} outlined />
                </td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}

function ColumnFilter({
  column,
  label,
  rows,
  value,
  onChange,
}: {
  column: string;
  label: string;
  rows: Task[];
  value: string;
  onChange: (value: string) => void;
}) {
  const kind = filterKind(column);
  const options = useMemo(
    () => (kind === 'list' ? filterOptions(rows, column, value) : []),
    [kind, rows, column, value],
  );
  if (kind === null) return null;
  if (kind === 'text') {
    return (
      <input
        type="text"
        aria-label={label}
        title={label}
        value={value}
        className={cn(FIELD, 'px-2')}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  return (
    <span className="relative block">
      <select
        aria-label={label}
        title={label}
        value={value}
        className={cn(FIELD, 'cursor-pointer appearance-none truncate pr-6 pl-2')}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">All</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <Icon
        name="chevronDown"
        size={14}
        className="pointer-events-none absolute top-[7px] right-1.5 text-muted-foreground"
      />
    </span>
  );
}
