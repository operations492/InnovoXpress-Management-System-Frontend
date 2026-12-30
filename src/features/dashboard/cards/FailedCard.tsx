import { useAlerts } from '@/store/alertsContext';
import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { STATUS_META } from '@/domain/status';
import { CardFrame } from '../CardFrame';
import { Ago, CardRow } from '../parts';
import { useCard } from '../useDashboard';

const pick = (d: DashboardDto) => d.failed;

export function FailedCard() {
  const alerts = useAlerts();
  const { data, failed } = useCard(pick);
  return (
    <CardFrame
      title="Recent Failed Tasks"
      more={boardLink({ board: 'failed' })}
      loading={!data}
      failed={failed}
      empty={data?.length === 0}
    >
      {data?.map((o) => {
        const address = [o.line1, o.city].filter(Boolean).join(', ') || '—';
        return (
          <CardRow
            key={o.id}
            onClick={() => alerts?.openOrder(o.id)}
            title={`${address}\n${o.receiverName}`}
            className="min-h-[51px]"
            value={
              <span className="block text-right font-normal leading-[18px]">
                <span className="block font-medium" style={{ color: STATUS_META.FAILED.colorVar }}>
                  {STATUS_META.FAILED.label}
                </span>
                <Ago at={o.at} className="block text-xs leading-[18px] text-muted-foreground" />
              </span>
            }
          >
            <span className="block truncate leading-[18px]">{address}</span>
            <span className="block truncate text-xs leading-[18px] text-muted-foreground">{o.receiverName}</span>
          </CardRow>
        );
      })}
    </CardFrame>
  );
}
