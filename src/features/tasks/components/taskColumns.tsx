/**
 * The cells of the orders table, and the pieces the phone's cards share with it. Each
 * special cell is its OWN click target: the number and the destination open View, the
 * driver cell opens Assign, the status badge opens Change Status, the pencil opens the
 * Task Card, and the arrow menu offers View / Ops Log / Change Status. There is no
 * Delete: the backend has no order delete, by design.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Icon, IconButton, Popover } from '@/ui';
import type { IconName } from '@/ui';
import { cn } from '@/lib/utils';
import { dash, secondNumber } from '@/domain/format';
import type { OrderNumbers } from '@/domain/format';
import { formatInZone } from '@/domain/businessTime';
import { isLate, isUrgent } from '@/domain/derive';
import { statusLabel } from '@/domain/status';
import type { Task } from '@/domain/types';
import { cellText } from '../columnFilters';
import { COLUMNS } from '../tasks.types';
import type { ColumnMeta } from '../tasks.types';
import { lacksProof } from './NoProofChip';

export interface ColumnHandlers {
  onView: (id: string) => void;
  onAssign: (id: string) => void;
  onChangeStatus: (id: string) => void;
  onEdit: (id: string) => void;
  onSort: (key: string) => void;
  sortKey: string | null;
  sortDir: 'asc' | 'desc';
  onOpenTableSettings: () => void;
  /** Opens the order view on its Ops Log tab. The menu item is hidden without it. */
  onOpenOpsLog?: (task: Task) => void;
  /** Opens the order view on its Chat tab. */
  onOpenChat: (task: Task) => void;
}

export function DriverCell({ task, onAssign }: { task: Task; onAssign: (id: string) => void }) {
  const assigned = task.driverAssigned && !!task.driver;
  return (
    <button
      type="button"
      className={cn(
        'ix-reset-btn ix-driver-cell ix-clip inline-flex max-w-[160px] items-center gap-1.5',
        assigned ? 'text-primary' : 'text-muted-foreground',
      )}
      title={assigned ? task.driver : 'Assign driver'}
      onClick={() => onAssign(task.id)}
    >
      <Icon name="user" size={14} />
      <span className="ix-clip">{assigned ? task.driver : 'Assign'}</span>
    </button>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button type="button" className="ix-reset-btn ix-menu-item" onClick={onClick}>
      {icon}
      {label}
    </button>
  );
}

export function RowActions({
  task,
  h,
  outlined = false,
}: {
  task: Task;
  h: ColumnHandlers;
  /** The table's look: one small outlined button in two halves. */
  outlined?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const half = outlined ? 'pointer-coarse:min-w-0 pointer-coarse:min-h-0 rounded-none' : undefined;
  return (
    <div
      className={cn(
        'inline-flex items-center justify-end',
        outlined ? 'overflow-hidden rounded-[6px] border border-input bg-card align-middle' : 'gap-0.5',
      )}
      onClick={(e) => e.stopPropagation()}
    >
      <IconButton size="sm" title="Edit task" className={half} onClick={() => h.onEdit(task.id)}>
        <Icon name="pencil" size={outlined ? 16 : 15} />
      </IconButton>
      <Popover
        open={open}
        onClose={close}
        align="right"
        width={180}
        trigger={
          <IconButton
            size="sm"
            title="More"
            active={open}
            className={outlined ? cn(half, 'w-6 border-l border-l-input') : undefined}
            onClick={() => setOpen((o) => !o)}
          >
            {outlined ? <Icon name="chevronDown" size={16} /> : <span className="text-xs">▾</span>}
          </IconButton>
        }
      >
        <div className="py-1">
          <MenuItem
            icon={<Icon name="search" size={15} />}
            label="View Details"
            onClick={() => {
              close();
              h.onView(task.id);
            }}
          />
          {h.onOpenOpsLog && (
            <MenuItem
              icon={<Icon name="note" size={15} />}
              label={task.opsLog?.count ? `Ops Log (${task.opsLog.count})` : 'Ops Log'}
              onClick={() => {
                close();
                h.onOpenOpsLog?.(task);
              }}
            />
          )}
          <MenuItem
            icon={<Icon name="refresh" size={15} />}
            label="Change Status"
            onClick={() => {
              close();
              h.onChangeStatus(task.id);
            }}
          />
        </div>
      </Popover>
    </div>
  );
}

/** The red tag a high-priority job carries on its leading column. */
export function HighTag() {
  return (
    <span
      title="High priority"
      className="shrink-0 rounded bg-danger px-1.5 py-0.5 text-[9.5px] font-bold uppercase leading-none tracking-wide text-on-accent"
    >
      High
    </span>
  );
}

/** Our own number, small, under an order that goes by its External ID. Nothing when ours is already the main one. */
export function SecondNumber({ order }: { order: OrderNumbers }) {
  const ours = secondNumber(order);
  if (!ours) return null;
  return (
    <span
      title="Our consignment number"
      className="ix-clip block max-w-[160px] text-[11px] leading-tight text-muted-foreground"
    >
      {ours}
    </span>
  );
}

const TAG = 'shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase leading-none tracking-wide';
const opsTime = (iso: string) =>
  formatInZone(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, 'en-US');

/** The driver's messages that no operator has read yet; opens the order's chat. `quiet`: the table's look. */
export function ChatBadge({
  task,
  onOpen,
  quiet = false,
}: {
  task: Task;
  onOpen: (task: Task) => void;
  quiet?: boolean;
}) {
  const n = task.chatUnread ?? 0;
  if (n === 0) return null;
  const label = `${n} unread ${n === 1 ? 'message' : 'messages'} from the driver`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={
        quiet
          ? 'inline-flex shrink-0 cursor-pointer items-center gap-[3px] text-xs font-medium text-primary'
          : cn(TAG, 'inline-flex cursor-pointer items-center gap-1 bg-primary text-on-accent')
      }
      onClick={() => onOpen(task)}
    >
      <Icon name="message" size={quiet ? 14 : 10} />
      {n > 99 ? '99+' : n}
    </button>
  );
}

/** Priority as a chip: red for High, muted for Low, plain for Normal. */
export function PriorityChip({ priority }: { priority: Task['priority'] }) {
  if (priority === 'High') return <HighTag />;
  if (priority === 'Low') {
    return (
      <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">Low</span>
    );
  }
  return <span className="text-muted-foreground">Normal</span>;
}

/* ------------------------------------------------------------- the table only */

const MARK_TONE = { red: 'text-danger', amber: 'text-warning', quiet: 'text-muted-foreground' };

/** A small sign after an order's number. The words are in its tooltip. */
function Mark({
  icon,
  tone,
  label,
  count,
}: {
  icon: IconName;
  tone: keyof typeof MARK_TONE;
  label: string;
  count?: number;
}) {
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      className={cn('inline-flex shrink-0 items-center gap-[3px] text-xs font-medium', MARK_TONE[tone])}
    >
      <Icon name={icon} size={14} />
      {count}
    </span>
  );
}

const some = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/**
 * What an operator must know about an order before opening it: late, cancelled by the
 * customer, an open action in the Ops Log, delivered without a proof, unread messages
 * from the driver, and its notes. Nothing for an order with none of these.
 */
function RowMarks({ task, now, h }: { task: Task; now: Date; h: ColumnHandlers }) {
  const log = task.opsLog;
  const notes = log?.count
    ? some(log.count, 'note') + (log.lastAt ? ` · last by ${log.lastByName ?? 'unknown'} at ${opsTime(log.lastAt)}` : '')
    : '';
  return (
    <>
      {isLate(task, now) && (
        <Mark icon="clock" tone="red" label={`Late: it had to be delivered by ${task.deliverBefore}`} />
      )}
      {log?.cancellation && (
        <Mark
          icon="ban"
          tone="red"
          label={`Cancelled by customer · ${opsTime(log.cancellation.at)} · ${log.cancellation.byName}`}
        />
      )}
      {!!log?.openActions && (
        <Mark
          icon="flag"
          tone="amber"
          label={`${some(log.openActions, 'open action')} in the Ops Log${notes && ` · ${notes}`}`}
        />
      )}
      {lacksProof(task) && (
        <Mark icon="camera" tone="amber" label="No proof: marked delivered by dispatch, without a delivery proof" />
      )}
      <ChatBadge task={task} onOpen={h.onOpenChat} quiet />
      {notes && !log?.openActions && <Mark icon="note" tone="quiet" label={notes} count={log?.count} />}
    </>
  );
}

/** The loudest thing in a row, and the same size in every one. Its colour is the row's. */
function StatusBadge({ task, onChangeStatus }: { task: Task; onChangeStatus: (id: string) => void }) {
  return (
    <button
      type="button"
      title="Change status"
      className="inline-flex h-[22px] w-full max-w-[130px] cursor-pointer items-center justify-center rounded-[4px] bg-[color-mix(in_srgb,var(--row-status)_var(--pill-mix),var(--pill-base))] align-middle text-xs leading-none font-medium text-[color-mix(in_srgb,var(--row-status)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--row-status)_var(--pill-line),transparent)] hover:bg-[color-mix(in_srgb,var(--row-status)_var(--pill-mix-hover),var(--pill-base))]"
      onClick={() => onChangeStatus(task.id)}
    >
      {statusLabel(task.status)}
    </button>
  );
}

/** Without a driver there is only the icon, so it is never read as a name. */
function TableDriver({ task, onAssign }: { task: Task; onAssign: (id: string) => void }) {
  const assigned = task.driverAssigned && !!task.driver;
  return (
    <button
      type="button"
      title={assigned ? task.driver : 'Assign driver'}
      aria-label={assigned ? undefined : 'Assign driver'}
      className="group/driver flex h-8 max-w-full cursor-pointer items-center gap-2"
      onClick={() => onAssign(task.id)}
    >
      <Icon
        name={assigned ? 'user' : 'userPlus'}
        size={16}
        className={cn('shrink-0', assigned ? 'text-muted-foreground' : 'text-primary')}
      />
      {assigned ? (
        <span className="truncate group-hover/driver:underline">{task.driver}</span>
      ) : (
        <span className="hidden font-medium text-primary group-hover/driver:inline group-focus-visible/driver:inline">
          Assign
        </span>
      )}
    </button>
  );
}

const HIGH_BADGE = (
  <span className="inline-block h-5 shrink-0 rounded-[4px] bg-tag-late px-2 text-xs leading-5 font-semibold text-tag-late-text">
    HIGH
  </span>
);

export interface TableColumn extends ColumnMeta {
  /** The full text, for a cell that may be cut off. */
  title?: (t: Task) => string;
  render: (t: Task) => ReactNode;
}

/** The columns on screen. `now` decides which orders are late. */
export function buildColumns(visibleKeys: string[], h: ColumnHandlers, now: Date): TableColumn[] {
  // The marks ride on whichever identifying column leads: the number by default, the
  // destination when the number is hidden. Priority too, if its own column is hidden.
  const leads = visibleKeys.includes('orderNo') ? 'orderNo' : 'dest';
  const highInLead = !visibleKeys.includes('priority');

  const opens = (key: 'orderNo' | 'dest') => (t: Task) => (
    <span className="flex min-w-0 items-center gap-1.5">
      <button
        type="button"
        title={cellText(t, key)}
        className={cn('cursor-pointer truncate text-left hover:underline', key === 'orderNo' && 'font-medium')}
        onClick={() => h.onView(t.id)}
      >
        {dash(cellText(t, key))}
      </button>
      {key === leads && (
        <>
          {highInLead && isUrgent(t) && HIGH_BADGE}
          <RowMarks task={t} now={now} h={h} />
        </>
      )}
    </span>
  );

  const special: Record<string, (t: Task) => ReactNode> = {
    orderNo: opens('orderNo'),
    dest: opens('dest'),
    status: (t) => <StatusBadge task={t} onChangeStatus={h.onChangeStatus} />,
    driver: (t) => <TableDriver task={t} onAssign={h.onAssign} />,
    priority: (t) =>
      isUrgent(t) ? (
        HIGH_BADGE
      ) : (
        <span className={t.priority === 'Low' ? 'text-muted-foreground' : undefined}>{t.priority}</span>
      ),
  };

  return visibleKeys.flatMap((key) => {
    const meta = COLUMNS.find((c) => c.key === key);
    if (!meta) return [];
    if (special[key]) return [{ ...meta, render: special[key] }];
    return [
      {
        ...meta,
        title: (t: Task) => cellText(t, key),
        render: (t: Task) => cellText(t, key) || <span className="text-muted-foreground">–</span>,
      },
    ];
  });
}
