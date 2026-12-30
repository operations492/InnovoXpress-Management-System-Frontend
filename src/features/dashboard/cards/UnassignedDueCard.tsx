import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAlerts } from '@/store/alertsContext';
import type { DashboardDto, DashboardUnassignedOrder } from '@/lib/api';
import { businessClock, businessDate } from '@/domain/businessTime';
import { decimal, mainNumber, secondNumber, shortDate } from '@/domain/format';
import { boardLink } from '@/domain/orderBoard';
import { cn } from '@/lib/utils';
import { CardFrame, Message } from '../CardFrame';
import { useCard } from '../useDashboard';

const pick = (d: DashboardDto) => ({ day: d.day, ...d.unassigned });

/* `border-separate`: a collapsed border scrolls away from under a sticky header. */
const TABLE = 'w-full border-separate border-spacing-0 text-left text-foreground';
const TH = 'sticky top-0 z-[1] h-[33px] border-b border-border bg-card px-2 first:pl-3 text-xs font-medium whitespace-nowrap text-muted-foreground';
const TD = 'h-[37px] border-b border-border px-2 first:pl-3 py-0.5 whitespace-nowrap';
const NUM = 'text-right tabular-nums';
const ROW = 'cursor-pointer hover:bg-surface-soft has-focus-visible:bg-surface-soft';

export function UnassignedDueCard() {
  const { data, failed } = useCard(pick);
  const [chosen, setChosen] = useState<string | null>(null);

  const customers = data?.customers ?? [];
  const current = customers.find((c) => c.id === chosen) ?? customers[0];
  // The first one counts as chosen too: a refresh that changes the order of the
  // list must not swap the orders someone is reading.
  if (current && current.id !== chosen) setChosen(current.id);

  const rows = data && current ? data.rows.filter((r) => r.clientId === current.id) : [];

  return (
    <CardFrame
      title="Due Today, Unassigned"
      more={boardLink({ board: 'unassigned-due' })}
      loading={!data}
      failed={failed}
      empty={!current}
      flush
    >
      {data && current && (
        <div className="@container h-full">
          <div className="flex h-full flex-col @min-[760px]:flex-row">
            <div className="max-h-[42%] shrink-0 overflow-auto border-b-[1.5px] border-border @min-[760px]:max-h-none @min-[760px]:w-[390px] @min-[760px]:border-r-[1.5px] @min-[760px]:border-b-0">
              <table className={TABLE} aria-label="Customers">
                <thead>
                  <tr>
                    <th className={TH}>Customer</th>
                    <th className={cn(TH, NUM)}>Orders</th>
                    <th className={cn(TH, NUM)}>Qty</th>
                    <th className={cn(TH, NUM)}>Weight lb</th>
                    <th className={cn(TH, NUM)}>Cubic</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => {
                    const on = c.id === current.id;
                    return (
                      <tr key={c.id} onClick={() => setChosen(c.id)} className={cn(ROW, on && 'bg-primary/8 hover:bg-primary/8')}>
                        <td className={cn(TD, 'w-full max-w-0 min-w-[110px]', on && 'shadow-[inset_3px_0_0_var(--primary)]')}>
                          {/* Its click reaches the row; the button is what the keyboard lands on. */}
                          <button
                            type="button"
                            aria-pressed={on}
                            title={c.name}
                            className={cn('block w-full cursor-pointer truncate text-left', on && 'font-medium')}
                          >
                            {c.name}
                          </button>
                        </td>
                        <td className={cn(TD, NUM, 'font-semibold')}>{decimal(c.orders)}</td>
                        <td className={cn(TD, NUM)}>{decimal(c.qty)}</td>
                        <td className={cn(TD, NUM)}>{decimal(c.weightLb)}</td>
                        <td className={cn(TD, NUM)}>{decimal(c.cubic, 4)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {/* A new list for every customer, so it starts at its top. */}
              <div key={current.id} className="min-h-0 flex-1 overflow-auto">
                {rows.length > 0 ? (
                  <Orders rows={rows} day={data.day} customer={current.name} />
                ) : (
                  <Message>Open the list to see these orders.</Message>
                )}
              </div>
              {current.orders > rows.length && (
                <p className="flex h-[33px] shrink-0 items-center gap-2 border-t border-border px-3 text-xs text-muted-foreground">
                  Showing {rows.length} of {decimal(current.orders)}
                  <Link
                    to={boardLink({ board: 'unassigned-due', clientId: current.id, who: current.name })}
                    className="font-medium text-primary hover:underline"
                  >
                    View all
                  </Link>
                </p>
              )}
            </div>
          </div>
        </div>
      )}
    </CardFrame>
  );
}

function Orders({ rows, day, customer }: { rows: DashboardUnassignedOrder[]; day: string; customer: string }) {
  const alerts = useAlerts();
  return (
    <table className={TABLE} aria-label={`Orders of ${customer}`}>
      <thead>
        <tr>
          <th className={TH}>Number</th>
          <th className={TH}>Due</th>
          <th className={TH}>Pickup</th>
          <th className={TH}>Deliver to</th>
          <th className={cn(TH, NUM)}>Qty</th>
          <th className={cn(TH, NUM)}>Weight lb</th>
          <th className={cn(TH, NUM)}>Cubic</th>
          <th className={TH}>Instructions</th>
          <th className={TH}>Additional services</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((o) => {
          const due = businessDate(o.deliverBefore);
          return (
            <tr key={o.id} onClick={() => alerts?.openOrder(o.id)} className={ROW}>
              <td className={TD}>
                <button type="button" className="block cursor-pointer text-left">
                  <TwoLines top={mainNumber(o)} below={secondNumber(o)} strong />
                </button>
              </td>
              <td className={cn(TD, 'tabular-nums')}>
                <span className="block leading-[18px]">
                  {shortDate(due)}, {businessClock(o.deliverBefore)}
                </span>
                {due < day && (
                  <span className="block w-fit rounded-sm bg-destructive/10 px-1 text-[11px] leading-[14px] font-medium text-destructive">
                    Overdue
                  </span>
                )}
              </td>
              <td className={TD}>
                <TwoLines top={o.senderName} below={o.senderCity} />
              </td>
              <td className={TD}>
                <TwoLines top={o.receiverName} below={o.city} />
              </td>
              <td className={cn(TD, NUM)}>{decimal(o.qty)}</td>
              <td className={cn(TD, NUM)}>{decimal(o.weightLb)}</td>
              <td className={cn(TD, NUM)}>{decimal(o.cubic, 4)}</td>
              <td className={TD}>
                <Cut text={o.instructions} />
              </td>
              <td className={TD}>
                <Cut text={o.services} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** A name with something smaller under it: 18 + 14 px, so the row keeps its 37 px. */
function TwoLines({ top, below, strong }: { top: string; below: string | null; strong?: boolean }) {
  return (
    <span
      // Order numbers differ in their last digits, so those must not be cut off.
      className={cn('block @min-[1400px]:max-w-[210px]', strong ? 'max-w-[190px]' : 'max-w-[150px]')}
      title={below ? `${top}\n${below}` : top}
    >
      <span className={cn('block truncate leading-[18px]', strong && 'font-medium')}>{top || '—'}</span>
      {below && <span className="block truncate text-xs leading-[14px] text-muted-foreground">{below}</span>}
    </span>
  );
}

function Cut({ text }: { text: string | null }) {
  if (!text) return <span className="text-muted-foreground">—</span>;
  return (
    <span className="block max-w-[150px] truncate @min-[1400px]:max-w-[260px]" title={text}>
      {text}
    </span>
  );
}
