import { useState, type CSSProperties, type ReactNode } from 'react';
import { Button, Icon, StatusChip } from '@/ui';
import type { IconName } from '@/ui';
import { Button as LinkButton } from '@/components/ui/button';
import { canAssignDriver, isClosedOff } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import { businessClock } from '@/domain/businessTime';
import {
  alertActions,
  alertOrders,
  alertSentence,
  alertTitle,
  durationText,
  minutesSince,
  resolutionText,
  windowText,
  type AlertDto,
} from '@/domain/alerts';
import { cn } from '@/lib/utils';
import type { AlertsValue } from '@/store/alertsContext';

/*
 * One alert, drawn the same way in a pop-up and in the Alert Centre — the look
 * operators saw in the mockup. Every button opens something that already
 * exists; the order number itself is the link to the order view.
 */

export const SEVERITY_STYLE = {
  CRITICAL: { stripe: 'var(--alert-critical)', soft: 'var(--alert-critical-soft)', text: 'var(--alert-critical-text)', icon: 'var(--alert-critical-icon)', label: 'Critical' },
  WARNING: { stripe: 'var(--alert-warning)', soft: 'var(--alert-warning-soft)', text: 'var(--alert-warning-text)', icon: 'var(--alert-warning-icon)', label: 'Warning' },
} as const;

const RULE_ICON: Record<string, IconName> = {
  NEEDS_DRIVER: 'user',
  NOT_STARTED: 'truck',
  LATE_PICKUP: 'clock',
  LATE_DELIVERY: 'clock',
  DRIVER_SILENT: 'pin',
  DRIVER_SIGNED_OUT: 'logout',
  LONG_WAIT: 'clock',
};

type Variant = 'toast' | 'row' | 'resolved';

/** The orders of a card: the first few, all of them, or all with a button each to give it another driver. */
type OrderList = 'short' | 'full' | 'reassign';

export function AlertCard({
  alert: a,
  ctx,
  variant,
  onClose,
  onHold,
  onDismiss,
}: {
  alert: AlertDto;
  ctx: AlertsValue;
  variant: Variant;
  /** Toast only: hide this pop-up (the alert stays in the centre). */
  onClose?: () => void;
  /** Toast only: someone opened its list of orders, so it must not fade. */
  onHold?: () => void;
  /** Centre only: open the "dismiss with reason" window. */
  onDismiss?: (a: AlertDto) => void;
}) {
  const [snoozing, setSnoozing] = useState(false);
  const [list, setList] = useState<OrderList>('short');
  const openList = (next: OrderList) => {
    setList(next);
    if (next !== 'short') onHold?.();
  };
  const sev = SEVERITY_STYLE[a.severity] ?? SEVERITY_STYLE.WARNING;
  const busy = ctx.busyId === a.id;
  const mine = a.claimedBy?.id === ctx.meId;
  const age = minutesSince(a.notifiedAt, ctx.nowMs);
  const ageText = age < 1 ? 'just now' : `${durationText(age)} ago`;
  const resolved = variant === 'resolved';

  const wrap: CSSProperties =
    variant === 'toast'
      ? {
          position: 'relative',
          background: 'var(--card)',
          border: '1px solid var(--line-default)',
          borderRadius: 13,
          boxShadow: 'var(--shadow-toast)',
          overflow: 'hidden',
          paddingLeft: 4,
        }
      : { position: 'relative', paddingLeft: 4 };

  return (
    <div role={variant === 'toast' ? 'alert' : undefined} aria-label={alertTitle(a.rule)} style={wrap}>
      <span
        aria-hidden
        style={{
          position: 'absolute',
          left: 0,
          top: variant === 'toast' ? 0 : 10,
          bottom: variant === 'toast' ? 0 : 10,
          width: variant === 'toast' ? 4 : 3,
          borderRadius: variant === 'toast' ? 0 : 3,
          background: resolved ? 'var(--alert-done)' : sev.stripe,
        }}
      />
      <div className="flex items-start gap-2.5 px-3 pt-3">
        <span
          className="grid size-[30px] flex-none place-items-center rounded-lg"
          style={{ background: resolved ? 'var(--alert-done-soft)' : sev.soft, color: resolved ? 'var(--alert-done-text)' : sev.icon }}
        >
          <Icon name={resolved ? 'check' : (RULE_ICON[a.rule] ?? 'bell')} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold leading-tight text-foreground">{alertTitle(a.rule)}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
            {!resolved && (
              <span
                className="rounded-full px-1.5 py-px text-[10px] font-bold uppercase tracking-wide"
                style={
                  a.severity === 'CRITICAL'
                    ? { background: sev.stripe, color: 'var(--text-on-accent)' }
                    : { background: sev.soft, color: sev.text }
                }
              >
                {sev.label}
              </span>
            )}
            <span>{resolved && a.resolvedAt ? `Resolved ${businessClock(a.resolvedAt)}` : ageText}</span>
            {variant === 'toast' && a.severity === 'CRITICAL' && <span>· stays until handled</span>}
            {a.status === 'SNOOZED' && a.snoozedUntil && <span>· snoozed until {businessClock(a.snoozedUntil)}</span>}
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            aria-label="Hide this pop-up"
            onClick={onClose}
            className="rounded-md p-1 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Icon name="x" size={14} />
          </button>
        )}
      </div>

      <div className="px-3 pl-[52px] pt-1.5 text-[13px] leading-snug text-foreground/85">
        {resolved ? <span className="font-medium">{resolutionText(a)}</span> : alertSentence(a, ctx.nowMs)}
        <Facts a={a} ctx={ctx} list={list} onList={openList} />
      </div>

      {!resolved && a.claimedBy && (
        <div className="px-3 pl-[52px] pt-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-accent-tint px-2 py-0.5 text-[11.5px] font-semibold text-primary">
            <Icon name="check" size={12} />
            {mine ? "You're on it" : `${a.claimedBy.name} is handling this`}
          </span>
        </div>
      )}

      {!resolved && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 pb-3 pl-[52px] pt-2.5">
          {snoozing ? (
            <>
              <span className="text-xs text-muted-foreground">Snooze for</span>
              {([15, 30, 60] as const).map((m) => (
                <Button
                  key={m}
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setSnoozing(false);
                    void ctx.snooze(a, m);
                  }}
                >
                  {m === 60 ? '1 h' : `${m} min`}
                </Button>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setSnoozing(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <>
              {alertActions(a.rule).map((action) => (
                <ActionButton
                  key={action}
                  action={action}
                  a={a}
                  ctx={ctx}
                  busy={busy}
                  mine={mine}
                  onSnooze={() => setSnoozing(true)}
                  reassigning={list === 'reassign'}
                  onReassign={() => openList(list === 'reassign' ? 'short' : 'reassign')}
                />
              ))}
              {onDismiss && (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => onDismiss(a)}>
                  Dismiss…
                </Button>
              )}
            </>
          )}
        </div>
      )}
      {resolved && <div className="pb-3" />}
    </div>
  );
}

function ActionButton({
  action,
  a,
  ctx,
  busy,
  mine,
  onSnooze,
  reassigning,
  onReassign,
}: {
  action: ReturnType<typeof alertActions>[number];
  a: AlertDto;
  ctx: AlertsValue;
  busy: boolean;
  mine: boolean;
  onSnooze: () => void;
  /** An alert about several orders: the list with a button on each is open. */
  reassigning: boolean;
  onReassign: () => void;
}) {
  const orderId = alertOrders(a)[0]?.id ?? null;
  const icon = (name: IconName) => <Icon name={name} size={13} />;
  switch (action) {
    case 'assign':
    case 'reassign':
      if (a.rule === 'DRIVER_SIGNED_OUT') {
        return (
          <Button size="sm" leadingIcon={icon('refresh')} aria-expanded={reassigning} onClick={onReassign}>
            Reassign
          </Button>
        );
      }
      return (
        <Button
          size="sm"
          variant={action === 'assign' ? 'primary' : 'utility'}
          leadingIcon={icon(action === 'assign' ? 'user' : 'refresh')}
          disabled={!orderId}
          onClick={() => orderId && ctx.openAssign(orderId)}
        >
          {action === 'assign' ? 'Assign' : 'Reassign'}
        </Button>
      );
    case 'call': {
      const mobile = a.driver?.mobile;
      return mobile ? (
        <LinkButton asChild variant="outline" size="sm">
          <a href={`tel:${mobile.replace(/[^\d+]/g, '')}`}>
            {icon('phone')}
            Call
          </a>
        </LinkButton>
      ) : (
        <Button size="sm" leadingIcon={icon('phone')} disabled title="This driver has no phone number">
          Call
        </Button>
      );
    }
    case 'chat':
      return (
        <Button
          size="sm"
          leadingIcon={icon('message')}
          disabled={!a.driver?.userId}
          title={a.driver?.userId ? undefined : 'This driver has no app login'}
          onClick={() => void ctx.openChat(a)}
        >
          Chat
        </Button>
      );
    case 'liveLocation':
      return (
        <Button
          size="sm"
          leadingIcon={icon('navigation')}
          disabled={!orderId}
          onClick={() => orderId && ctx.openLiveLocation(orderId)}
        >
          Live location
        </Button>
      );
    case 'claim':
      if (a.claimedBy) return null; // the pill above already says who has it
      return (
        <Button
          size="sm"
          variant={a.rule === 'NEEDS_DRIVER' ? 'utility' : 'primary'}
          leadingIcon={icon('check')}
          disabled={busy || mine}
          onClick={() => void ctx.claim(a)}
        >
          I'm on it
        </Button>
      );
    case 'snooze':
      return (
        <Button size="sm" variant="ghost" leadingIcon={icon('clock')} disabled={busy} onClick={onSnooze}>
          Snooze
        </Button>
      );
    default:
      return null;
  }
}

/** An order as a card names it. A completed one comes without a status. */
interface ListedOrder {
  id: string;
  orderNo: string;
  clientName: string;
  status?: string;
}

function OrderLink({ order, ctx }: { order: ListedOrder; ctx: AlertsValue }) {
  return (
    <button
      type="button"
      onClick={() => ctx.openOrder(order.id)}
      className="font-mono text-[12.5px] font-medium text-primary underline decoration-primary/30 underline-offset-2 outline-none hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring/50"
      title="Open the order"
    >
      {order.orderNo}
    </button>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </>
  );
}

/** Orders on a card before "+N more". */
const SHORT_LIST = 3;

/** The orders a card is about. "+N more" opens all of them, each one a link to its order. */
export function OrdersFact({
  orders,
  ctx,
  open,
  onOpen,
  action,
}: {
  orders: ListedOrder[];
  ctx: AlertsValue;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** A button beside each order. */
  action?: (order: ListedOrder) => ReactNode;
}) {
  const more = orders.length - SHORT_LIST;
  return (
    <Fact label={orders.length > 1 ? 'Orders' : 'Order'}>
      {/* A route can hold hundreds of orders, so the open list scrolls by itself. */}
      <ul
        className={cn(
          'flex flex-col',
          action ? 'gap-2.5' : 'gap-1',
          open && 'max-h-60 overflow-y-auto overscroll-contain',
        )}
      >
        {(open ? orders : orders.slice(0, SHORT_LIST)).map((order) => (
          <li key={order.id} className="flex flex-wrap items-center gap-1.5">
            <OrderLink order={order} ctx={ctx} />
            <span className="text-muted-foreground">· {order.clientName}</span>
            {order.status && <StatusChip status={order.status as TaskStatus} />}
            {action?.(order)}
          </li>
        ))}
      </ul>
      {more > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
          className="mt-1 rounded-sm font-semibold text-primary outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          {open ? 'Show less' : `+${more} more`}
        </button>
      )}
    </Fact>
  );
}

/** Another driver for one order: the picker before the start, Change status once it is under way. */
function ReassignOrder({ order, ctx }: { order: ListedOrder; ctx: AlertsValue }) {
  const status = order.status as TaskStatus;
  // Settled since the last check: there is nothing left to reassign.
  if (status === 'DELIVERED' || isClosedOff(status)) return null;
  return canAssignDriver(status) ? (
    <Button size="sm" aria-label={`Assign ${order.orderNo}`} onClick={() => ctx.openAssign(order.id)}>
      Assign
    </Button>
  ) : (
    <Button
      size="sm"
      aria-label={`Change status of ${order.orderNo}`}
      onClick={() => void ctx.openChangeDriver(order.id)}
    >
      Change status
    </Button>
  );
}

function Facts({
  a,
  ctx,
  list,
  onList,
}: {
  a: AlertDto;
  ctx: AlertsValue;
  list: OrderList;
  onList: (list: OrderList) => void;
}) {
  const orders = alertOrders(a);
  const o = orders.at(0);
  const silent = a.rule === 'DRIVER_SILENT';
  const mobile = a.rule === 'DRIVER_SIGNED_OUT' ? a.driver?.mobile : null;
  return (
    <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2.5 gap-y-1 text-[12.5px]">
      {orders.length > 0 && (
        <OrdersFact
          orders={orders}
          ctx={ctx}
          open={list !== 'short'}
          onOpen={(open) => onList(open ? 'full' : 'short')}
          action={list === 'reassign' ? (order) => <ReassignOrder order={order} ctx={ctx} /> : undefined}
        />
      )}
      {a.driver && a.rule !== 'NEEDS_DRIVER' && (
        <Fact label="Driver">
          {a.driver.name}
          {/* Written out too: not every desk can start a call from the browser. */}
          {mobile && ` · ${mobile}`}
        </Fact>
      )}
      {a.rule === 'LONG_WAIT' && a.facts.waitingSince && (
        <Fact label="Arrived">{businessClock(a.facts.waitingSince)}</Fact>
      )}
      {silent && (
        <Fact label="Last seen">
          {a.facts.lastPositionAt ? businessClock(a.facts.lastPositionAt) : 'No location received yet'}
        </Fact>
      )}
      {o && !silent && (a.rule === 'NEEDS_DRIVER' || a.rule === 'NOT_STARTED' || a.rule === 'LATE_PICKUP') && (
        <Fact label="Pickup">{windowText(o.pickupAfter, o.pickupBefore)}</Fact>
      )}
      {o && (a.rule === 'LATE_DELIVERY' || silent || a.rule === 'NEEDS_DRIVER') && (
        <Fact label="Deliver by">{businessClock(o.deliverBefore)}</Fact>
      )}
    </dl>
  );
}
