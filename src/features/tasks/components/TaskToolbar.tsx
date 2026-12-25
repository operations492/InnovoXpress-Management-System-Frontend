import type { ReactNode } from 'react';
import { Badge, Button, Icon, IconButton, Input, Select } from '@/ui';
import type { IconName } from '@/ui';
import type { RowTotals } from '@/domain/derive';

/** The Ops Log filter over the loaded rows: any row, rows with an open action, rows a customer cancelled. */
export type OpsFilter = 'any' | 'open' | 'cancelled';

const OPS_FILTER_OPTIONS: { value: OpsFilter; label: string }[] = [
  { value: 'any', label: 'Ops: Any' },
  { value: 'open', label: 'Ops: Open actions' },
  { value: 'cancelled', label: 'Ops: Cancelled' },
];

const isOpsFilter = (v: string): v is OpsFilter => v === 'any' || v === 'open' || v === 'cancelled';

export interface ToolbarActions {
  onNewTask: () => void;
  onAssign: () => void;
  onRoute: () => void;
  onUnassign: () => void;
  onChangeStatus: () => void;
  onTableSettings: () => void;
  onEditFirst: () => void;
  onClearSelection: () => void;
}

interface TaskToolbarProps {
  selectedCount: number;
  totals: RowTotals;
  tableQ: string;
  onTableQ: (q: string) => void;
  actions: ToolbarActions;
  opsFilter: OpsFilter;
  onOpsFilterChange: (f: OpsFilter) => void;
  /** Shown in both bars: that not every order is loaded. On the left, because pop-ups lie over the right. */
  older: ReactNode;
}

function GroupIcon({ name, title, onClick }: { name: IconName; title: string; onClick: () => void }) {
  return (
    <IconButton size="sm" title={title} onClick={onClick}>
      <Icon name={name} size={16} />
    </IconButton>
  );
}

export function TaskToolbar({
  selectedCount,
  totals,
  tableQ,
  onTableQ,
  actions,
  opsFilter,
  onOpsFilterChange,
  older,
}: TaskToolbarProps) {
  if (selectedCount > 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 border-b bg-muted px-3 py-2 sm:px-4">
        <Button size="sm" variant="utility" leadingIcon={<Icon name="user" size={15} />} onClick={actions.onAssign}>
          Assign
        </Button>
        <Button
          size="sm"
          variant="utility"
          leadingIcon={<Icon name="navigation" size={15} />}
          onClick={actions.onRoute}
        >
          Assign & route
        </Button>
        <Button size="sm" variant="utility" leadingIcon={<Icon name="x" size={15} />} onClick={actions.onUnassign}>
          Unassign
        </Button>
        <Button
          size="sm"
          variant="utility"
          leadingIcon={<Icon name="refresh" size={15} />}
          onClick={actions.onChangeStatus}
        >
          Change status
        </Button>

        {older}

        <div className="flex-1" />

        <button
          type="button"
          className="ix-reset-btn inline-flex items-center gap-1.5"
          onClick={actions.onClearSelection}
          title="Clear selection"
        >
          <Badge tone="danger" soft={false}>
            {selectedCount} {selectedCount === 1 ? 'task' : 'tasks'} selected
          </Badge>
          <Icon name="x" size={14} className="text-muted-foreground" />
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2 sm:gap-3 sm:px-4">
      <div className="inline-flex items-center gap-0.5 rounded-md border border-input p-0.5">
        <GroupIcon name="user" title="Assign" onClick={actions.onAssign} />
        <GroupIcon name="pencil" title="Edit" onClick={actions.onEditFirst} />
        <GroupIcon name="columns" title="Table settings" onClick={actions.onTableSettings} />
      </div>

      {older}

      <div className="flex-1" />

      <div className="flex items-center gap-4 text-sm">
        <span className="font-semibold text-foreground">{totals.count} Tasks</span>
      </div>

      <div className="w-[160px]">
        <Select
          aria-label="Ops Log filter"
          title="Filter by Ops Log"
          value={opsFilter}
          options={OPS_FILTER_OPTIONS}
          onChange={(e) => {
            const v = e.target.value;
            if (isOpsFilter(v)) onOpsFilterChange(v);
          }}
        />
      </div>

      <div className="w-full sm:w-[220px]">
        <Input
          icon={<Icon name="search" size={15} />}
          placeholder="Search in table"
          value={tableQ}
          onChange={(e) => onTableQ(e.target.value)}
        />
      </div>
    </div>
  );
}
