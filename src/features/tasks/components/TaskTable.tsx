import { TaskCardList } from './TaskCardList';
import { TaskGrid } from './TaskGrid';
import type { TaskGridProps } from './TaskGrid';

/** The orders: one card each on a phone, one line each in the table everywhere else. */
export function TaskTable({ phone, emptyText = 'No tasks found', ...grid }: TaskGridProps & { phone: boolean }) {
  if (!phone) return <TaskGrid {...grid} emptyText={emptyText} />;
  return (
    <TaskCardList
      rows={grid.rows}
      selected={grid.selected}
      onToggleRow={grid.onToggleRow}
      emptyText={emptyText}
      handlers={grid.handlers}
    />
  );
}
