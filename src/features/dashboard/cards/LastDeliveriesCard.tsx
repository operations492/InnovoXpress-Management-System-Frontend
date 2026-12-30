import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { mainNumber } from '@/domain/format';
import { useAlerts } from '@/store/alertsContext';
import { CardFrame } from '../CardFrame';
import { Ago } from '../parts';
import { useCard } from '../useDashboard';

const HEAD = 'h-[37px] px-3 text-xs text-muted-foreground';
const CELL = 'truncate px-3 py-0';

export function LastDeliveriesCard() {
  const { data, failed } = useCard((d) => d.lastDeliveries);
  // The order view that opens on any page lives with the alerts.
  const alerts = useAlerts();
  return (
    <CardFrame title="Last Deliveries" loading={!data} failed={failed} empty={data?.length === 0} flush>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={`${HEAD} w-[32%]`}>Driver</TableHead>
            <TableHead className={HEAD}>Delivered to</TableHead>
            <TableHead className={`${HEAD} w-[104px]`}>When</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {data?.map((d) => (
            <TableRow
              key={d.driverId}
              onClick={() => alerts?.openOrder(d.id)}
              className="h-[37px] cursor-pointer hover:bg-surface-soft"
            >
              <TableCell className={CELL}>
                {/* The keyboard's way in; its click reaches the row like any other. */}
                <button
                  type="button"
                  title={d.driver}
                  aria-label={`${d.driver}, open order ${mainNumber(d)}`}
                  className="max-w-full cursor-pointer truncate rounded-sm align-middle outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  {d.driver}
                </button>
              </TableCell>
              <TableCell
                className={CELL}
                title={`${[d.receiverName, d.city].filter(Boolean).join(', ')}\n${mainNumber(d)}`}
              >
                {d.receiverName}
                {d.city && <span className="text-muted-foreground">, {d.city}</span>}
              </TableCell>
              <TableCell className={`${CELL} text-muted-foreground tabular-nums`}>
                <Ago at={d.at} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </CardFrame>
  );
}
