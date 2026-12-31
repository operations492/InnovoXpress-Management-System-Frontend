import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { cn } from '@/lib/utils';
import { Icon } from '@/ui';
import { CardFrame } from '../CardFrame';
import { CardRow } from '../parts';
import { useCard } from '../useDashboard';

const ROWS = [
  { key: 'active', label: 'Active', icon: 'truck', tint: 'bg-accent-tint text-primary', to: boardLink({ board: 'active' }) },
  { key: 'completed', label: 'Completed today', icon: 'check', tint: 'bg-success/15 text-success', to: boardLink({ board: 'delivered-today' }) },
  // The server cannot filter New by itself: the tab narrows the unassigned orders.
  { key: 'fresh', label: 'New', icon: 'plus', tint: 'bg-info/15 text-info', to: boardLink({ board: 'unassigned' }, 'new') },
  { key: 'today', label: 'Due today', icon: 'clock', tint: 'bg-warning/10 text-warning', to: boardLink({ board: 'due-today' }) },
] as const;

/** Added up from the same counts the status and customer cards show, so they always agree. */
const select = (d: DashboardDto) => ({
  active: Object.values(d.byStatus).reduce((sum, n) => sum + n, 0),
  completed: d.customers.reduce((sum, c) => sum + c.delivered, 0),
  fresh: d.fresh,
  today: d.customers.reduce((sum, c) => sum + c.today, 0),
});

export function TaskOverviewCard() {
  const { data, failed } = useCard(select);
  return (
    <CardFrame title="Task Overview" loading={!data} failed={failed}>
      {data &&
        ROWS.map((r) => (
          <CardRow
            key={r.key}
            to={r.to}
            className="min-h-[51px]"
            lead={
              <span className={cn('grid size-[35px] shrink-0 place-items-center rounded-full', r.tint)}>
                <Icon name={r.icon} size={17} aria-hidden />
              </span>
            }
            value={data[r.key]}
          >
            {r.label}
          </CardRow>
        ))}
    </CardFrame>
  );
}
