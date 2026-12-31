import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { CardFrame } from '../CardFrame';
import { CardRow } from '../parts';
import { useCard } from '../useDashboard';

const select = (d: DashboardDto) =>
  d.customers
    .map((c) => ({ id: c.id, name: c.name, open: c.overdue + c.today + c.later }))
    .filter((c) => c.open > 0)
    .sort((a, b) => b.open - a.open);

export function CustomerCard() {
  const { data, failed } = useCard(select);
  const most = data?.[0]?.open ?? 1;
  return (
    <CardFrame
      title="Active Tasks by Customer"
      more={boardLink({ board: 'active' })}
      loading={!data}
      failed={failed}
      empty={data?.length === 0}
    >
      {data?.map((c) => (
        <CardRow
          key={c.id}
          to={boardLink({ board: 'active', clientId: c.id, who: c.name })}
          title={c.name}
          value={c.open}
          // There can be hundreds: the browser skips the ones out of sight.
          className="[contain-intrinsic-size:auto_37px] [content-visibility:auto]"
        >
          <span className="flex items-center gap-2.5">
            <span className="w-2/5 shrink-0 truncate">{c.name}</span>
            <span aria-hidden className="flex-1">
              <span className="block h-2 min-w-0.5 rounded-full bg-chart-created" style={{ width: `${(c.open / most) * 100}%` }} />
            </span>
          </span>
        </CardRow>
      ))}
    </CardFrame>
  );
}
