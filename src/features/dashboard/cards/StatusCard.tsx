import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { OPEN_STATUSES, STATUS_META } from '@/domain/status';
import { CardFrame } from '../CardFrame';
import { CardRow } from '../parts';
import { useCard } from '../useDashboard';

const select = (d: DashboardDto) => d.byStatus;

export function StatusCard() {
  const { data, failed } = useCard(select);
  const parts = OPEN_STATUSES.map((status) => ({
    status,
    n: data?.[status] ?? 0,
    label: STATUS_META[status].label,
    color: STATUS_META[status].colorVar,
  })).filter((p) => p.n > 0);

  return (
    <CardFrame
      title="Active Tasks by Status"
      more={boardLink({ board: 'active' })}
      loading={!data}
      failed={failed}
      empty={parts.length === 0}
    >
      {/* The rows below say the same in words. */}
      <div aria-hidden className="mx-2 mb-2 flex h-[15px] gap-[2px] overflow-hidden rounded-full">
        {parts.map((p) => (
          <span
            key={p.status}
            title={`${p.label}: ${p.n}`}
            className="min-w-[3px] basis-0"
            style={{ flexGrow: p.n, background: p.color }}
          />
        ))}
      </div>
      {parts.map((p) => (
        <CardRow
          key={p.status}
          to={boardLink({ board: 'active', status: p.status, who: p.label })}
          lead={<span aria-hidden className="size-3.5 shrink-0 rounded-full" style={{ background: p.color }} />}
          value={p.n}
          // All seven fit in the card's default size.
          className="min-h-[29px]"
        >
          {p.label}
        </CardRow>
      ))}
    </CardFrame>
  );
}
