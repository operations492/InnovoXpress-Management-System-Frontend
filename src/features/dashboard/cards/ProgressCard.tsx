import { Link } from 'react-router-dom';
import type { DashboardCustomer, DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import type { OrderBoard } from '@/domain/orderBoard';
import { cn } from '@/lib/utils';
import { CardFrame } from '../CardFrame';
import { useCard } from '../useDashboard';

type Counts = Pick<DashboardCustomer, 'overdue' | 'today' | 'later' | 'delivered'>;

const COLUMNS: readonly { key: keyof Counts; label: string; board: OrderBoard; width: string }[] = [
  { key: 'overdue', label: 'Overdue', board: 'overdue', width: 'w-[68px]' },
  { key: 'today', label: 'Due today', board: 'due-today', width: 'w-[76px]' },
  { key: 'later', label: 'Not due yet', board: 'not-due', width: 'w-[84px]' },
  { key: 'delivered', label: 'Delivered today', board: 'delivered-today', width: 'w-[108px]' },
];

const TH = 'sticky top-0 z-10 h-[33px] border-b border-border bg-card px-2 text-xs font-medium whitespace-nowrap text-muted-foreground';
const TD = 'h-[37px] border-b border-border px-2';

const select = (d: DashboardDto) => d.customers;

export function ProgressCard() {
  const { data, failed } = useCard(select);
  const all: Counts = { overdue: 0, today: 0, later: 0, delivered: 0 };
  for (const c of data ?? []) for (const { key } of COLUMNS) all[key] += c[key];

  return (
    <CardFrame title="Today's Progress" loading={!data} failed={failed} empty={data?.length === 0} flush>
      {/* Separate borders: a collapsed one would scroll away from under the sticky header. */}
      <table className="w-full min-w-[620px] table-fixed border-separate border-spacing-0">
        <thead>
          <tr>
            <th scope="col" className={cn(TH, 'pl-3 text-left')}>
              Customer
            </th>
            <th scope="col" className={cn(TH, 'w-[18%] text-left')}>
              Progress
            </th>
            {COLUMNS.map((c) => (
              <th key={c.key} scope="col" className={cn(TH, c.width, 'text-right')}>
                {c.label}
              </th>
            ))}
            <th scope="col" className={cn(TH, 'w-[60px] pr-3 text-right')}>
              Total
            </th>
          </tr>
        </thead>
        <tbody>
          <Row name="All customers" counts={all} bold />
          {data?.map((c) => <Row key={c.id} name={c.name} clientId={c.id} counts={c} />)}
        </tbody>
      </table>
    </CardFrame>
  );
}

/** One customer, or all of them when there is no `clientId`. */
function Row({ name, clientId, counts, bold }: { name: string; clientId?: string; counts: Counts; bold?: boolean }) {
  return (
    <tr className={cn('hover:bg-surface-soft', bold && 'font-semibold')}>
      <th scope="row" title={name} className={cn(TD, 'truncate pl-3 text-left', bold ? 'font-semibold' : 'font-normal')}>
        {name}
      </th>
      <td className={TD}>
        <Progress {...counts} />
      </td>
      {COLUMNS.map(({ key, board }) => {
        const n = counts[key];
        return (
          <td key={key} className={cn(TD, 'text-right tabular-nums')}>
            {n > 0 ? (
              <Link
                to={boardLink({ board, clientId, who: clientId && name })}
                className={cn('hover:underline', key === 'overdue' ? 'text-destructive' : 'hover:text-primary')}
              >
                {n}
              </Link>
            ) : (
              <span className="text-muted-foreground">0</span>
            )}
          </td>
        );
      })}
      <td className={cn(TD, 'pr-3 text-right tabular-nums')}>
        {counts.overdue + counts.today + counts.later + counts.delivered}
      </td>
    </tr>
  );
}

/** How much of today's work is done. Orders not due yet are no part of it. */
function Progress({ overdue, today, delivered }: Counts) {
  const work = delivered + today + overdue;
  if (work === 0) return null;
  const text = `${delivered} of ${work} done`;
  return (
    <div title={text}>
      <span className="sr-only">{text}</span>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-success" style={{ width: `${(delivered / work) * 100}%` }} />
      </div>
    </div>
  );
}
