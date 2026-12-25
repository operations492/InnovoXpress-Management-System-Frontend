import { useMemo } from 'react';
import { DataTable } from '@/ui';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { TaskCardList } from './TaskCardList';
import type { Task } from '@/domain/types';
import { buildColumns } from './taskColumns';
import type { ColumnHandlers } from './taskColumns';

interface TaskTableProps {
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
}

export function TaskTable({
  rows,
  visibleKeys,
  selected,
  onToggleRow,
  onToggleAll,
  allChecked,
  emptyText = 'No tasks found',
  handlers,
}: TaskTableProps) {
  const columns = useMemo(() => buildColumns(visibleKeys, handlers), [visibleKeys, handlers]);
  const phone = useMediaQuery(PHONE_QUERY);

  if (phone) {
    return (
      <TaskCardList
        rows={rows}
        selected={selected}
        onToggleRow={onToggleRow}
        emptyText={emptyText}
        handlers={handlers}
      />
    );
  }

  return (
    <DataTable<Task>
      columns={columns}
      rows={rows}
      selectable
      selectedKeys={selected}
      rowKey={(r) => r.id}
      onToggleRow={(key) => onToggleRow(String(key))}
      onToggleAll={onToggleAll}
      headerChecked={allChecked}
      emptyText={emptyText}
      // High priority must be impossible to miss in a long list.
      rowClassName={(r) =>
        r.priority === 'High' ? 'bg-danger/[0.06] hover:bg-danger/10' : undefined
      }
    />
  );
}
