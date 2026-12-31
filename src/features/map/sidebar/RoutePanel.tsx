import { useEffect, useMemo, useRef, useState } from 'react';
import { useToast } from '@/components/Toast';
import { Button, ConfirmDialog, Icon, Select, StatusChip } from '@/ui';
import { cn } from '@/lib/utils';
import { formatInZone } from '@/domain/businessTime';
import { mainNumber, secondNumber } from '@/domain/format';
import type { TaskStatus } from '@/domain/status';
import { api } from '@/lib/api';
import type { CancelRouteInput, RouteDto, RouteOptimiseDto, RouteStopDto } from '@/lib/api';
import { printDocument } from '@/lib/print';
import { useRouteActions, useRouteFindings } from '../hooks/usePlannedRoute';
import { routeStopState } from '../pins/pinIcon';
import { isCollected, lateText, routeName, stillLate, unplacedText } from '../state/routePlan';
import { CancelRouteDialog, cancelledText } from './CancelRouteDialog';

/**
 * One of a driver's planned routes, in the DRIVERS tab. `RouteTabs` picks which.
 *
 * Stops are numbered and reorderable. Two ways to move one, on purpose: dragging is
 * what an operator reaches for, and the up/down buttons are what works with a
 * keyboard, on a touchpad, and when a list is long enough to need scrolling
 * mid-drag. Neither is a fallback for the other.
 *
 * Reordering is applied optimistically to the local list so the numbers move under
 * the cursor, then saved. Routing is metered, so a change (reorder, remove, an order
 * unassigned) costs no routing call: the server answers `accurate: false`, the line
 * is straight segments and the km/time are the ones from before the change. The
 * operator presses Recalculate (one call) when the order is settled — the honest
 * cost of the order they chose, even when that is worse than the optimiser's. It is
 * always offered: a route driven later in the day needs the traffic of that hour.
 *
 * The driver cannot see a route until "Send to driver" publishes it. Changes after
 * that do NOT reach the phone on their own: the header says the driver still has the
 * sent version, and "Resend to driver" publishes the new one.
 *
 * A finished route stays until the end of the day, read-only: the server refuses
 * every change to it.
 */

interface RoutePanelProps {
  route: RouteDto;
  /** null while no proposal is on screen. */
  proposal: RouteOptimiseDto | null;
  busy: boolean;
  /** This one and the next two reject when they are refused; the panel says why. */
  onReorder: (consignmentIds: string[]) => Promise<unknown>;
  /** Asks for a suggestion with this choice. Applying the suggestion is what saves the choice. */
  onOptimise: (meetDeadlines: boolean) => Promise<unknown>;
  onApplyProposal: () => Promise<unknown>;
  onDismissProposal: () => void;
  onOpenTask: (taskId: string) => void;
}

const ISSUE_LABEL: Record<RouteStopDto['issues'][number], string> = {
  delivered: 'Delivered',
  'out-of-order': 'Done out of order',
  reassigned: 'Moved to another driver',
  unassigned: 'No longer assigned',
  'address-moved': 'Address changed since planning',
};

const CHOICES = [
  { value: 'deadlines', label: 'Meet delivery times' },
  { value: 'fastest', label: 'Fastest route' },
];
const choiceOf = (meetDeadlines: boolean) => CHOICES[meetDeadlines ? 0 : 1];

/** For what answers a press: it may appear above or below the part of the panel on screen. */
const intoView = (el: HTMLElement | null) => {
  el?.scrollIntoView?.({ block: 'nearest' });
};

/** Send stays in sight below a long list of stops. */
const SEND_BAR = 'sticky bottom-0 z-[1] bg-card py-1.5';

/** Give it `key={route.id}`: its dialogs, list and picked choice belong to one route. */
export function RoutePanel({
  route,
  proposal,
  busy,
  onReorder,
  onOptimise,
  onApplyProposal,
  onDismissProposal,
  onOpenTask,
}: RoutePanelProps) {
  /** The order just dragged, so it feels instant. Only until the server answers, yes or no. */
  const [moved, setMoved] = useState<RouteStopDto[] | null>(null);
  const order = moved ?? route.stops;
  const [dragId, setDragId] = useState<string | null>(null);

  const { flash } = useToast();
  const actions = useRouteActions();
  const findings = useRouteFindings(route);
  /** Why the last action on this route was refused. */
  const [actionError, setActionError] = useState<string | null>(null);
  /** The choice picked here but not saved. Null follows the route's own. */
  const [picked, setPicked] = useState<boolean | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  /** Kept after closing so the dialog's text does not blank during its exit animation. */
  const [removeTarget, setRemoveTarget] = useState<RouteStopDto | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  useEffect(() => setMoved(null), [route.stops]);

  const onScreen = useRef(false);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  /**
   * Runs one action and says why it was refused; resolves to whether it was done.
   *
   * Awaited, not given to `mutate`: callbacks of an unmounted component never run, and
   * the operator often opens the next driver while a Send is still on its way.
   */
  const attempt = async (refusal: string, action: () => Promise<unknown>): Promise<boolean> => {
    setActionError(null);
    try {
      await action();
      return true;
    } catch (err) {
      const { message } = err as Error;
      if (onScreen.current) setActionError(message);
      else flash(`${routeName(route)} for ${route.driver.name} ${refusal}: ${message}`);
      return false;
    }
  };

  const working =
    busy ||
    actions.send.isPending ||
    actions.removeStop.isPending ||
    actions.recalculate.isPending ||
    actions.cancel.isPending;
  const finished = route.status !== 'ACTIVE';
  const meetDeadlines = picked ?? route.meetDeadlines;
  /** The line is straight segments and the totals predate the last change. */
  const stale = route.accurate === false;
  const changedSinceSent = Boolean(!finished && route.sent && route.changedSinceSent);
  const sentAt = route.sent
    ? formatInZone(route.sent.at, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    : null;

  const move = async (from: number, to: number) => {
    if (to < 0 || to >= order.length || from === to) return;
    const next = [...order];
    const [stop] = next.splice(from, 1);
    next.splice(to, 0, stop);
    setMoved(next);
    const saved = await attempt('was not changed', () =>
      onReorder(next.map((s) => s.consignmentId)),
    );
    // Send publishes the saved order, so an order that was not saved must not stay on screen.
    if (!saved) setMoved(null);
  };

  const send = () => attempt('was not sent', () => actions.send.mutateAsync(route.id));

  const recalculate = () =>
    attempt('was not recalculated', () =>
      actions.recalculate.mutateAsync({ routeId: route.id, version: route.version }),
    );

  /** Every piece label of the route, one PDF, in the route's stop order. */
  const printLabels = () => {
    setActionError(null);
    printDocument(() => api.routeLabelsPdf(route.id), setActionError);
  };

  // Awaited, not given to `mutate`: by the time it is done the route is off the list
  // and this panel is gone, and callbacks of an unmounted component never run.
  const cancelRoute = async (input: Pick<CancelRouteInput, 'orders' | 'reason'>) => {
    setCancelError(null);
    try {
      const res = await actions.cancel.mutateAsync({
        routeId: route.id,
        driverId: route.driver.id,
        version: route.version,
        ...input,
      });
      setCancelling(false);
      flash(cancelledText(res, route.driver.name));
    } catch (err) {
      setCancelError((err as Error).message);
    }
  };

  const askRemove = (stop: RouteStopDto) => {
    setRemoveTarget(stop);
    setRemoveOpen(true);
  };

  const confirmRemove = async () => {
    if (!removeTarget) return;
    const { consignmentId } = removeTarget;
    await attempt('was not changed', () =>
      actions.removeStop.mutateAsync({ routeId: route.id, consignmentId, version: route.version }),
    );
    setRemoveOpen(false);
  };

  const totals = useMemo(
    () => ({
      km: route.distanceM === null ? null : route.distanceM / 1000,
      mins: route.durationS === null ? null : Math.round(route.durationS / 60),
    }),
    [route.distanceM, route.durationS],
  );

  const progress = route.progress ?? null;
  const pickedUp = useMemo(
    () => route.stops.filter((s) => isCollected(s.status)).length,
    [route.stops],
  );
  /** What the last planning named, without the stops delivered or given more time since. */
  const notes = useMemo(() => {
    const done = new Set(
      route.stops.filter((s) => s.issues.includes('delivered')).map((s) => s.consignmentId),
    );
    const left = <T extends { consignmentId: string }>(stops: T[] | undefined) =>
      stops?.filter((s) => !done.has(s.consignmentId));
    const late = stillLate(left(findings?.late), route.stops);
    return [lateText(late), unplacedText(left(findings?.unplaced))].filter(Boolean);
  }, [findings, route.stops]);
  /** A suggestion can take a minute, and arrive when another route is on screen. */
  const suggestion = !finished && proposal?.routeId === route.id ? proposal : null;
  const progressPct =
    progress && progress.total > 0 ? Math.min(100, (progress.delivered / progress.total) * 100) : 0;

  return (
    <div className="flex min-h-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 px-1">
        <div className="flex min-w-0 flex-col">
          <span className="text-xs font-semibold text-foreground">
            Planned route · {route.stops.length} stops
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            <span data-testid="route-totals" className={cn(stale && 'opacity-60')}>
              {totals.km === null ? '—' : `${totals.km.toFixed(1)} km`}
              {totals.mins === null ? '' : ` · ${formatMins(totals.mins)}`}
              {stale && (totals.km !== null || totals.mins !== null) && ' (before changes)'}
            </span>
            {route.sequenceSource === 'MANUAL' && ' · your order'}
          </span>
          <span data-testid="route-sent-state" className="text-[11px]">
            {finished ? (
              <span className="text-success">Complete</span>
            ) : changedSinceSent ? (
              <span className="text-warning">
                Changed since sent — the driver still has the {sentAt} version
              </span>
            ) : route.sent ? (
              <span className="text-foreground">Sent {sentAt}</span>
            ) : (
              <span className="text-muted-foreground">
                Not sent: {route.driver.name} can&apos;t see this route yet
              </span>
            )}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            variant="utility"
            size="sm"
            className="max-md:min-h-9"
            onClick={printLabels}
            disabled={working || route.stops.length === 0}
          >
            <Icon name="receipt" size={13} />
            Print labels
          </Button>
          {!finished && (
            <Button
              variant="ghost"
              size="sm"
              className="max-md:min-h-9 max-md:min-w-9"
              onClick={() => {
                setCancelError(null);
                setCancelling(true);
              }}
              disabled={working}
              title="Cancel route"
              aria-label="Cancel route"
            >
              <Icon name="trash" size={13} />
            </Button>
          )}
        </div>
      </div>

      {!finished && (
        <div className="flex flex-wrap items-center gap-1 px-1">
          {/* Picking does nothing yet: the choice goes with the next Re-optimise. */}
          <Select
            aria-label="How the stop order is chosen"
            className="h-7 text-xs max-md:h-9"
            style={{ flex: '1 1 10rem' }}
            options={CHOICES}
            value={choiceOf(meetDeadlines).value}
            onChange={(e) => setPicked(e.target.value === choiceOf(true).value)}
            disabled={working}
          />
          <Button
            variant="utility"
            size="sm"
            className="max-md:min-h-9"
            onClick={() => void attempt('was not optimised', () => onOptimise(meetDeadlines))}
            disabled={working}
          >
            <Icon name="refresh" size={13} />
            Re-optimise
          </Button>
          <Button
            variant="utility"
            size="sm"
            className="max-md:min-h-9"
            onClick={() => void recalculate()}
            disabled={working}
            title="Update the line, km and times with the traffic of now. Never moves a stop."
          >
            <Icon name="clock" size={13} />
            {actions.recalculate.isPending ? 'Recalculating…' : 'Recalculate'}
          </Button>
        </div>
      )}

      {stale && !finished && (
        // Routing is metered, so a change never calls it on its own. The operator
        // decides when the order is settled enough to pay for an accurate line.
        <p
          data-testid="route-not-accurate"
          className="rounded-md bg-warning/10 px-2.5 py-2 text-[11px] text-warning"
        >
          Route not accurate — the order changed since it was calculated.
          {notes.length === 0 && ' Press Recalculate to check delivery times.'}
        </p>
      )}

      {progress && (
        <div className="flex flex-col gap-1 px-1">
          <div
            role="progressbar"
            aria-label="Stops delivered"
            aria-valuemin={0}
            aria-valuemax={progress.total}
            aria-valuenow={progress.delivered}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-success transition-[width]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span data-testid="route-progress" className="text-[10px] tabular-nums text-muted-foreground">
            {`Picked up ${pickedUp} of ${progress.total} · Delivered ${progress.delivered} of ${progress.total}`}
          </span>
        </div>
      )}

      {notes.length > 0 && !finished && (
        <div
          data-testid="route-findings"
          className="flex flex-col gap-1 rounded-md bg-warning/10 px-2.5 py-2 text-[11px] text-warning"
        >
          {notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      )}

      {route.geometryError && (
        <p className="rounded-md bg-warning/5 px-2.5 py-2 text-[11px] text-warning">
          {route.geometryError}
        </p>
      )}

      {route.needsReview && (
        // A flag, never an action. Silently re-planning a driver's route mid-shift
        // is how they end up doubling back and stop trusting it.
        <p className="rounded-md bg-warning/5 px-2.5 py-2 text-[11px] text-warning">
          Some stops changed since this was planned — check the flagged rows below.
        </p>
      )}

      {actionError && (
        <p ref={intoView} className="scroll-mb-12 rounded-md bg-danger/5 px-2.5 py-2 text-[11px] text-danger">
          {actionError}
        </p>
      )}

      {suggestion && (
        <Suggestion
          proposal={suggestion}
          // The same order can still carry another choice, and applying is what saves it.
          newChoice={suggestion.meetDeadlines !== route.meetDeadlines}
          disabled={working}
          onApply={() => {
            setPicked(null);
            void attempt('was not changed', onApplyProposal);
          }}
          onDismiss={() => {
            setPicked(null);
            onDismissProposal();
          }}
        />
      )}

      <ol className="flex min-h-0 flex-col gap-0.5 overflow-y-auto">
        {order.map((stop, i) => {
          const look = routeStopState(stop, route.nextSeq);
          // 'delivered' is progress, shown by the tick. A done stop carries no
          // amber except the one note that is about it being done.
          const issues = stop.issues.filter(
            (issue) => issue !== 'delivered' && (!look.done || issue === 'out-of-order'),
          );
          return (
            <li
              key={stop.consignmentId}
              draggable={!working && !finished}
              onDragStart={() => setDragId(stop.consignmentId)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (!dragId) return;
                const from = order.findIndex((s) => s.consignmentId === dragId);
                setDragId(null);
                void move(from, i);
              }}
              onDragEnd={() => setDragId(null)}
              className={cn(
                'group flex min-w-0 items-center gap-2 rounded-md border-l-[3px] bg-card px-2 py-1.5',
                look.done
                  ? 'border-l-border'
                  : look.flagged
                    ? 'border-l-[var(--status-warning)]'
                    : 'border-l-primary',
                look.next && 'border-l-[5px] bg-primary/5',
                dragId === stop.consignmentId && 'opacity-50',
              )}
            >
              {look.done ? (
                <span
                  className="grid size-5 shrink-0 place-items-center rounded-full bg-success-fill text-on-accent"
                  aria-label="Delivered"
                  title="Delivered"
                >
                  <Icon name="check" size={11} />
                </span>
              ) : (
                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[10px] font-bold text-on-accent tabular-nums">
                  {i + 1}
                </span>
              )}

              <button
                type="button"
                onClick={() => onOpenTask(stop.consignmentId)}
                className="ix-reset-btn flex min-w-0 flex-1 flex-col text-left"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {look.next && (
                    <span className="shrink-0 rounded bg-primary px-1 text-[9px] font-bold uppercase leading-[14px] tracking-wide text-on-accent">
                      Next
                    </span>
                  )}
                  <span
                    className={cn(
                      'ix-clip min-w-0 text-[12px]',
                      look.done ? 'text-muted-foreground' : 'text-foreground',
                    )}
                  >
                    <b className="font-semibold">{stop.receiverName}</b>
                    {stop.receiverLine1 ? ` · ${stop.receiverLine1}` : ''}
                  </span>
                </span>
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="ix-clip min-w-0 text-[10px] text-muted-foreground">
                    {/* Ours comes last, so a narrow sidebar cuts it before the city. */}
                    {[mainNumber(stop), stop.receiverCity, secondNumber(stop)].filter(Boolean).join(' · ')}
                  </span>
                  <StatusChip
                    status={stop.status as TaskStatus}
                    style={{ height: 16, gap: 4, paddingInline: 6, fontSize: 9.5, flexShrink: 0 }}
                  />
                </span>
                {issues.map((issue) => (
                  <span key={issue} className="ix-clip text-[10px] text-warning">
                    {ISSUE_LABEL[issue]}
                  </span>
                ))}
              </button>

              {!finished && !look.done && route.stops.length > 1 && (
                <span className="flex shrink-0 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:opacity-100">
                  <button
                    type="button"
                    title="Remove from route"
                    aria-label={`Remove ${mainNumber(stop)} from route`}
                    className="ix-reset-btn grid place-items-center rounded px-1 text-muted-foreground hover:text-danger disabled:opacity-30 max-md:min-h-9 max-md:min-w-9"
                    disabled={working}
                    onClick={() => askRemove(stop)}
                  >
                    <Icon name="x" size={12} />
                  </button>
                </span>
              )}

              {/* Keyboard and touch path. Drag alone would make this unusable with a
                  keyboard and awkward on a long, scrolling list. */}
              {!finished && (
                <span className="flex shrink-0 flex-col opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 max-md:flex-row max-md:gap-1 max-md:opacity-100">
                  <button
                    type="button"
                    className="ix-reset-btn px-1 text-muted-foreground hover:text-foreground disabled:opacity-30 max-md:min-h-9 max-md:min-w-9"
                    aria-label={`Move ${mainNumber(stop)} up`}
                    disabled={i === 0 || working}
                    onClick={() => void move(i, i - 1)}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    className="ix-reset-btn px-1 text-muted-foreground hover:text-foreground disabled:opacity-30 max-md:min-h-9 max-md:min-w-9"
                    aria-label={`Move ${mainNumber(stop)} down`}
                    disabled={i === order.length - 1 || working}
                    onClick={() => void move(i, i + 1)}
                  >
                    ▼
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ol>

      {!route.sent && !finished && (
        // Until this is pressed the driver cannot see the route.
        <div className={SEND_BAR}>
          <Button
            variant="primary"
            size="sm"
            className="w-full max-md:min-h-9"
            onClick={() => void send()}
            disabled={working}
          >
            <Icon name="send" size={13} />
            {actions.send.isPending ? 'Sending…' : 'Send to driver'}
          </Button>
        </div>
      )}

      {changedSinceSent && (
        // Changes after sending stay here until the operator publishes them — the
        // phone keeps the sent version, so a half-finished edit never reaches a driver.
        <div className={cn(SEND_BAR, 'flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1')}>
          <Button
            variant="primary"
            size="sm"
            className="min-w-[9rem] flex-1 max-md:min-h-9"
            onClick={() => void send()}
            disabled={working}
          >
            <Icon name="send" size={13} />
            {actions.send.isPending ? 'Sending…' : 'Resend to driver'}
          </Button>
          {stale && (
            <span className="min-w-0 text-[10px] text-muted-foreground">
              Tip: Recalculate first so your km/time are right.
            </span>
          )}
        </div>
      )}

      {cancelling && !finished && (
        <CancelRouteDialog
          route={route}
          busy={actions.cancel.isPending}
          error={cancelError}
          onConfirm={(input) => void cancelRoute(input)}
          onClose={() => setCancelling(false)}
        />
      )}

      <ConfirmDialog
        open={removeOpen}
        title="Remove stop"
        body={`Remove ${removeTarget ? mainNumber(removeTarget) : 'this order'} from this route? The order stays assigned to the driver. ${
          route.sent
            ? `${route.driver.name} keeps the sent version of the route until you press Resend to driver.`
            : `${route.driver.name} now sees it as a normal job.`
        }${
          // Which orders the sent version holds is not known here, only that it differs.
          changedSinceSent
            ? ` If this order was added after the last Send, ${route.driver.name} now sees it as a normal job.`
            : ''
        }`}
        confirmLabel="Remove"
        busy={actions.removeStop.isPending}
        onConfirm={() => void confirmRemove()}
        onCancel={() => setRemoveOpen(false)}
      />
    </div>
  );
}

/** What Optimise would change. Meeting delivery times can cost driving time, so it is not always a saving. */
function Suggestion({
  proposal,
  newChoice,
  disabled,
  onApply,
  onDismiss,
}: {
  proposal: RouteOptimiseDto;
  newChoice: boolean;
  disabled: boolean;
  onApply: () => void;
  onDismiss: () => void;
}) {
  const { distanceM, durationS } = proposal.saves;
  const mins = durationS === null ? null : Math.round(durationS / 60);
  const { proposed } = proposal;
  const canApply = !proposal.unchanged || newChoice;

  return (
    <div
      ref={intoView}
      data-testid="route-proposal"
      className="scroll-mb-12 flex flex-col gap-1 rounded-md border bg-muted/40 px-2.5 py-2 text-[11px]"
    >
      {proposal.unchanged ? (
        newChoice ? (
          <p className="text-foreground">
            The stop order stays the same. Save “{choiceOf(proposal.meetDeadlines).label}” for this route?
          </p>
        ) : (
          <p className="text-muted-foreground">This is already the best order we can find.</p>
        )
      ) : mins === null ? (
        // Nothing to compare with: the route changed or a stop was delivered since the last
        // calculation, so its own figures are of another run. A dash, never NaN or a made-up
        // 0, when the engine could not measure the new order either.
        <p className="text-foreground">
          The new order takes{' '}
          <b className="tabular-nums">
            {proposed.durationS === null ? '—' : formatMins(Math.round(proposed.durationS / 60))}
          </b>
          {proposed.distanceM !== null && (
            <>
              {' '}
              and <b className="tabular-nums">{(proposed.distanceM / 1000).toFixed(1)} km</b>
            </>
          )}{' '}
          for the stops that are left. To compare it with yours, press Recalculate and then
          Re-optimise.
        </p>
      ) : mins < 0 ? (
        <p className="text-foreground">
          A different order would take <b className="tabular-nums">{formatMins(-mins)}</b> longer.
        </p>
      ) : mins === 0 ? (
        <p className="text-foreground">A different order would take about the same time.</p>
      ) : (
        <p className="text-foreground">
          A different order would save <b className="tabular-nums">{formatMins(mins)}</b>
          {distanceM !== null && distanceM > 0 && (
            <>
              {' '}
              and <b className="tabular-nums">{(distanceM / 1000).toFixed(1)} km</b>
            </>
          )}
          .
        </p>
      )}
      {[lateText(proposal.late), unplacedText(proposal.unplaced)].filter(Boolean).map((note) => (
        <p key={note} className="text-warning">
          {note}
        </p>
      ))}
      <div className="mt-1 flex flex-wrap gap-2 max-md:[&>button]:min-h-9">
        {canApply && (
          <Button variant="primary" size="sm" onClick={onApply} disabled={disabled}>
            Apply
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onDismiss}>
          {canApply ? 'Keep mine' : 'Close'}
        </Button>
      </div>
    </div>
  );
}

function formatMins(mins: number): string {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m === 0 ? `${h} h` : `${h} h ${m}m`;
}
