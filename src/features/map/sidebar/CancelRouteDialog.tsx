import { useId, useState } from 'react';
import { Button, Modal, Textarea } from '@/ui';
import { cn } from '@/lib/utils';
import { isOpenStatus } from '@/domain/status';
import type { CancelRouteInput, CancelRouteResultDto, RouteDto } from '@/lib/api';
import { OPS_REASON_MAX, OPS_REASON_MIN } from '@/features/opsLog/opsLogFormat';
import { isCollected, routeName } from '../state/routePlan';

interface CancelRouteDialogProps {
  route: RouteDto;
  busy: boolean;
  error: string | null;
  onConfirm: (input: Pick<CancelRouteInput, 'orders' | 'reason'>) => void;
  onClose: () => void;
}

/**
 * Closing one route, and what becomes of its orders.
 *
 * Giving them back is the default, because a cancelled route usually means "plan it
 * again". Parcels already on the van stay with the driver then: someone still has to
 * deliver them. Mount it to open it, so it never starts with an old reason.
 */
export function CancelRouteDialog({ route, busy, error, onConfirm, onClose }: CancelRouteDialogProps) {
  const uid = useId();
  const [orders, setOrders] = useState<CancelRouteInput['orders']>('unassign');
  const [reason, setReason] = useState('');

  const name = route.driver.name;
  const open = route.stops.filter((s) => isOpenStatus(s.status));
  const onVan = open.filter((s) => isCollected(s.status)).length;
  const waiting = open.length - onVan;
  const reasonMissing = orders === 'cancel' && reason.trim().length < OPS_REASON_MIN;

  const options = [
    {
      value: 'unassign',
      label: 'Unassign the orders',
      about: [
        waiting > 0 && `${waiting} ${waiting === 1 ? 'goes' : 'go'} back to Unassigned.`,
        onVan > 0 && `${onVan} already picked up ${onVan === 1 ? 'stays' : 'stay'} with ${name} to deliver.`,
      ],
    },
    {
      value: 'cancel',
      label: 'Cancel the orders too',
      about: [
        open.length === 1
          ? 'The undelivered order is set to Cancelled.'
          : `All ${open.length} undelivered orders are set to Cancelled.`,
        onVan > 0 && `${name} is told to bring back the ${onVan} already picked up.`,
      ],
    },
  ] as const;

  return (
    <Modal
      open
      // Closing would hide the outcome of a request that is already on its way.
      onClose={() => {
        if (!busy) onClose();
      }}
      title={`Cancel ${routeName(route)}`}
      width={440}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="utility" size="sm" className="max-md:h-9" onClick={onClose} disabled={busy}>
            Keep route
          </Button>
          <Button
            variant="danger"
            size="sm"
            className="max-md:h-9"
            onClick={() =>
              onConfirm(orders === 'cancel' ? { orders, reason: reason.trim() } : { orders })
            }
            disabled={busy || reasonMissing}
          >
            {busy ? 'Cancelling…' : orders === 'cancel' ? 'Cancel route and orders' : 'Cancel route'}
          </Button>
        </div>
      }
    >
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-3">
        <legend className="sr-only">What happens to the orders</legend>
        {error && (
          <p role="alert" className="rounded-md bg-danger/5 px-2.5 py-2 text-xs text-danger">
            {error}
          </p>
        )}

        {options.map((o) => (
          <label
            key={o.value}
            className={cn(
              'flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors',
              'has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
              orders === o.value ? 'border-primary bg-accent' : 'border-border hover:bg-muted',
            )}
          >
            <input
              type="radio"
              name={`${uid}-orders`}
              value={o.value}
              checked={orders === o.value}
              onChange={() => setOrders(o.value)}
              aria-labelledby={`${uid}-${o.value}`}
              aria-describedby={`${uid}-${o.value}-about`}
              className="mt-0.5 size-3.5 shrink-0 accent-primary outline-none"
            />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span id={`${uid}-${o.value}`} className="text-sm font-medium">
                {o.label}
              </span>
              <span id={`${uid}-${o.value}-about`} className="text-xs text-muted-foreground">
                {o.about.filter(Boolean).join(' ')}
              </span>
            </span>
          </label>
        ))}

        {orders === 'cancel' && (
          <div className="flex flex-col gap-1">
            <label htmlFor={`${uid}-reason`} className="text-xs font-medium">
              Reason
            </label>
            <Textarea
              id={`${uid}-reason`}
              rows={2}
              value={reason}
              maxLength={OPS_REASON_MAX}
              required
              aria-describedby={`${uid}-reason-about`}
              onChange={(e) => setReason(e.target.value)}
            />
            <p id={`${uid}-reason-about`} className="text-[11px] text-muted-foreground">
              Saved in the history of each order. At least {OPS_REASON_MIN} characters.
            </p>
          </div>
        )}

        {route.sent && (
          <p className="text-xs text-muted-foreground">{name} will be told it was cancelled.</p>
        )}
      </fieldset>
    </Modal>
  );
}

/** What the toast says afterwards. The server's counts: a parcel may have been picked up meanwhile. */
export function cancelledText(res: CancelRouteResultDto, driverName: string): string {
  const parts = [
    res.unassigned > 0 && `${res.unassigned} back to Unassigned`,
    res.cancelled > 0 && `${res.cancelled} ${res.cancelled === 1 ? 'order' : 'orders'} cancelled`,
    res.kept > 0 && `${res.kept} still with ${driverName}`,
  ].filter(Boolean);
  return `Route ${res.routeNo} cancelled${parts.length ? `: ${parts.join(', ')}` : ''}`;
}
