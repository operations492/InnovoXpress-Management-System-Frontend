import { Checkbox, StatusChip } from '@/ui';
import { cn } from '@/lib/utils';
import { isUrgent } from '@/domain/derive';
import { dash, mainNumber } from '@/domain/format';
import type { Task } from '@/domain/types';
import { NoProofChip } from './NoProofChip';
import { ChatBadge, DriverCell, HighTag, RowActions, SecondNumber, type ColumnHandlers } from './taskColumns';

/**
 * The consignment list on a phone: one card per order instead of a twelve
 * column table nobody can read at 390px. Same handlers as the table, so every
 * tap does what the matching cell does there — order number opens it, the
 * status chip changes status, the driver line assigns, the pencil edits.
 */
export function TaskCardList({
  rows,
  selected,
  onToggleRow,
  emptyText = 'No tasks found',
  handlers: h,
}: {
  rows: Task[];
  selected: string[];
  onToggleRow: (id: string) => void;
  emptyText?: string;
  handlers: ColumnHandlers;
}) {
  if (rows.length === 0) {
    return <p className="py-10 text-center text-[13px] text-muted-foreground">{emptyText}</p>;
  }

  return (
    <ul className="flex flex-col gap-2">
      {rows.map((t) => {
        const high = isUrgent(t);
        return (
          <li
            key={t.id}
            className={cn(
              'rounded-lg border bg-card p-3 text-[12.5px] shadow-xs',
              high && 'border-danger/40 bg-danger/[0.04]',
              selected.includes(t.id) && 'ring-2 ring-primary/40',
            )}
          >
            <div className="flex items-start gap-2.5">
              <span className="pt-0.5">
                <Checkbox checked={selected.includes(t.id)} onChange={() => onToggleRow(t.id)} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  {high && <HighTag />}
                  <button
                    type="button"
                    className="ix-reset-btn truncate font-mono text-[13px] font-semibold text-primary"
                    onClick={() => h.onView(t.id)}
                  >
                    {dash(mainNumber(t))}
                  </button>
                  <ChatBadge task={t} onOpen={h.onOpenChat} />
                </div>
                <SecondNumber order={t} />
                <div className="truncate text-muted-foreground">
                  {[t.merchant, t.serviceLevel].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1">
                <StatusChip status={t.status} onClick={() => h.onChangeStatus(t.id)} />
                <NoProofChip task={t} />
              </div>
            </div>

            <button
              type="button"
              className="ix-reset-btn mt-2 block w-full text-left"
              onClick={() => h.onView(t.id)}
            >
              <span className="block truncate font-medium text-foreground">
                {[t.recipient, t.destCity].filter(Boolean).join(' · ') || '—'}
              </span>
              <span className="block truncate text-muted-foreground">{dash(t.dest)}</span>
            </button>

            <div className="mt-2 flex items-center gap-2 border-t pt-2">
              <div className="min-w-0 flex-1">
                <DriverCell task={t} onAssign={h.onAssign} />
              </div>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                {t.qty} pc · {dash(t.createdTime)}
              </span>
              <RowActions task={t} h={h} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
