/**
 * Column definitions for the task table. Each special cell is its OWN click target
 * (the prototype's distinct interactions): the destination opens View, the driver
 * cell opens Assign, the status chip opens Change Status, the pencil opens the Task
 * Card, and the ▾ menu offers View / Ops Log / Change Status. There is no Delete: the backend
 * has no order delete, by design.
 */
import { useState } from 'react';
import type { ReactNode } from 'react';
import { Icon, IconButton, Popover, StatusChip } from '@/ui';
import type { ColumnDef } from '@/ui';
import { cn } from '@/lib/utils';
import { dash, mainNumber, secondNumber } from '@/domain/format';
import type { OrderNumbers } from '@/domain/format';
import { formatInZone } from '@/domain/businessTime';
import type { Task } from '@/domain/types';
import { COLUMNS } from '../tasks.types';
import { NoProofChip } from './NoProofChip';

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

const TEXT_ACCESSOR: Record<string, (t: Task) => string> = {
  serviceLevel: (t) => t.serviceLevel,
  destCity: (t) => t.destCity,
  qty: (t) => String(t.qty),
  recipient: (t) => t.recipient,
  description: (t) => t.description,
  deliverBefore: (t) => t.deliverBefore,
  createdTime: (t) => t.createdTime,
  type: (t) => t.type,
  dispatchAddress: (t) => t.dispatchAddress,
  requester: (t) => t.requester,
  requesterPhone: (t) => t.requesterPhone,
  destNotes: (t) => t.destNotes,
  recipientPhone: (t) => t.recipientPhone,
  recipientEmail: (t) => t.recipientEmail,
  pickupAfter: (t) => t.pickupAfter,
  priority: (t) => t.priority,
  merchant: (t) => t.merchant,
  externalId: (t) => t.externalId,
  taskId: (t) => t.id,
};

function SortableHeader({
  label,
  active,
  dir,
  onSort,
}: {
  label: string;
  active: boolean;
  dir: 'asc' | 'desc';
  onSort: () => void;
}) {
  return (
    <button
      type="button"
      className="ix-reset-btn t-table-head inline-flex items-center gap-1 text-foreground"
      onClick={onSort}
    >
      {label}
      <span className={cn('text-[10px]', active ? 'text-foreground' : 'text-muted-foreground')}>
        {active ? (dir === 'asc' ? '▲' : '▼') : '↕'}
      </span>
    </button>
  );
}

function DestCell({ task, onView }: { task: Task; onView: (id: string) => void }) {
  return (
    <button
      type="button"
      className="ix-reset-btn ix-dest ix-clip block max-w-[230px]"
      title={task.dest}
      onClick={() => onView(task.id)}
    >
      {dash(task.dest)}
    </button>
  );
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

export function RowActions({ task, h }: { task: Task; h: ColumnHandlers }) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <div className="inline-flex items-center justify-end gap-0.5" onClick={(e) => e.stopPropagation()}>
      <IconButton size="sm" title="Edit task" onClick={() => h.onEdit(task.id)}>
        <Icon name="pencil" size={15} />
      </IconButton>
      <Popover
        open={open}
        onClose={close}
        align="right"
        width={180}
        trigger={
          <IconButton size="sm" title="More" active={open} onClick={() => setOpen((o) => !o)}>
            <span className="text-xs">▾</span>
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
      className="shrink-0 rounded bg-danger px-1.5 py-0.5 text-[9.5px] font-bold uppercase leading-none tracking-wide text-white"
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

/**
 * The Ops Log flags a row carries: a grey note count, a red CANCELLED while a
 * customer cancellation stands, and an amber Action while any note awaits one.
 * Retracted notes are already excluded by the server. Renders nothing for an
 * order with no notes.
 */
export function OpsLogBadges({ task }: { task: Task }) {
  const log = task.opsLog;
  if (!log || (log.count === 0 && !log.cancellation && log.openActions === 0)) return null;
  const countTitle =
    `${log.count} ${log.count === 1 ? 'note' : 'notes'}` +
    (log.lastAt ? ` · last by ${log.lastByName ?? 'unknown'} at ${opsTime(log.lastAt)}` : '');
  return (
    <>
      {log.count > 0 && (
        <span title={countTitle} className={cn(TAG, 'bg-muted text-muted-foreground')}>
          {log.count}
        </span>
      )}
      {log.cancellation && (
        <span
          title={`Cancelled by customer · ${opsTime(log.cancellation.at)} · ${log.cancellation.byName}`}
          className={cn(TAG, 'bg-danger text-white')}
        >
          Cancelled
        </span>
      )}
      {log.openActions > 0 && (
        <span
          title={`${log.openActions} open ${log.openActions === 1 ? 'action' : 'actions'} in the Ops Log`}
          className={cn(TAG, 'bg-warning text-white')}
        >
          Action
        </span>
      )}
    </>
  );
}

/** The driver's messages that no operator has read yet; opens the order's chat. */
export function ChatBadge({ task, onOpen }: { task: Task; onOpen: (task: Task) => void }) {
  const n = task.chatUnread ?? 0;
  if (n === 0) return null;
  const label = `${n} unread ${n === 1 ? 'message' : 'messages'} from the driver`;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn(TAG, 'inline-flex cursor-pointer items-center gap-1 bg-primary text-white')}
      onClick={() => onOpen(task)}
    >
      <Icon name="message" size={10} />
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

export function buildColumns(visibleKeys: string[], h: ColumnHandlers): ColumnDef<Task>[] {
  // The HIGH tag rides on whichever identifying column leads: the order
  // number by default, the destination when the order number is hidden.
  const tagOn = visibleKeys.includes('orderNo') ? 'orderNo' : 'dest';
  const cols: ColumnDef<Task>[] = visibleKeys.map((key) => {
    const meta = COLUMNS.find((c) => c.key === key);
    const header = (
      <SortableHeader
        label={meta?.label ?? key}
        active={h.sortKey === key}
        dir={h.sortDir}
        onSort={() => h.onSort(key)}
      />
    );
    const base = { key, header, width: meta?.width, align: meta?.align };

    if (key === 'dest')
      return {
        ...base,
        render: (t: Task) =>
          tagOn === 'dest' ? (
            <span className="flex items-center gap-1.5">
              {t.priority === 'High' && <HighTag />}
              <DestCell task={t} onView={h.onView} />
              <OpsLogBadges task={t} />
              <ChatBadge task={t} onOpen={h.onOpenChat} />
            </span>
          ) : (
            <DestCell task={t} onView={h.onView} />
          ),
      };
    if (key === 'priority')
      return { ...base, render: (t: Task) => <PriorityChip priority={t.priority} /> };
    // The order number leads the default layout, so it opens View the way the
    // destination address did when that column led.
    if (key === 'orderNo')
      return {
        ...base,
        render: (t: Task) => (
          <span className="flex items-center gap-1.5">
            {t.priority === 'High' && <HighTag />}
            <span className="min-w-0">
              <button
                type="button"
                className="ix-reset-btn ix-dest ix-clip block max-w-[160px]"
                title={mainNumber(t)}
                onClick={() => h.onView(t.id)}
              >
                {dash(mainNumber(t))}
              </button>
              <SecondNumber order={t} />
            </span>
            <OpsLogBadges task={t} />
            <ChatBadge task={t} onOpen={h.onOpenChat} />
          </span>
        ),
      };
    if (key === 'driver')
      return { ...base, render: (t: Task) => <DriverCell task={t} onAssign={h.onAssign} /> };
    if (key === 'status')
      return {
        ...base,
        render: (t: Task) => (
          <span className="inline-flex flex-wrap items-center gap-1">
            <StatusChip status={t.status} onClick={() => h.onChangeStatus(t.id)} />
            <NoProofChip task={t} />
          </span>
        ),
      };

    const accessor = TEXT_ACCESSOR[key];
    return {
      ...base,
      render: (t: Task) => {
        const value = accessor ? accessor(t) : '';
        return (
          <span className="ix-clip block" style={{ maxWidth: meta?.width ?? 180 }} title={value}>
            {dash(value)}
          </span>
        );
      },
    };
  });

  cols.push({
    key: '__actions',
    width: 92,
    align: 'right',
    header: (
      <IconButton accent title="Table settings" onClick={h.onOpenTableSettings}>
        <Icon name="columns" size={16} />
      </IconButton>
    ),
    render: (t: Task) => <RowActions task={t} h={h} />,
  });

  return cols;
}
