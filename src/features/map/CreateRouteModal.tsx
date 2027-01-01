import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Avatar, Button, Checkbox, Modal } from '@/ui';
import { DriverShiftTag } from '@/components/DriverShiftTag';
import { useToast } from '@/components/Toast';
import { useAlerts } from '@/store/alertsContext';
import { cn } from '@/lib/utils';
import { mainNumber } from '@/domain/format';
import { newClientMessageId } from '@/lib/chatCache';
import { ApiError } from '@/lib/api';
import type { MapDriverDto, PlanRouteInput, RouteDto, RoutePlaceInput } from '@/lib/api';
import { AddressField, type AddressValue } from '@/features/tasks/components/AddressAutocomplete';
import { useMapDrivers } from './hooks/useMapData';
import { routeKey, useDriverRoutes, useRouteActions } from './hooks/usePlannedRoute';
import {
  isCollected,
  lateText,
  mustGoBackFor,
  refusedOrders,
  routeName,
  sortForRoute,
  unplacedText,
  type RoutableOrder,
  type RouteSort,
} from './state/routePlan';

const EMPTY: AddressValue = { line1: '', province: '', city: '', postcode: '', lat: null, lng: null };
const NONE: ReadonlyMap<string, string> = new Map();
const NO_MOVES: ReadonlySet<string> = new Set();

/** Pickups closer than this count as "the same place" as the Start. */
const PICKUP_MATCH_M = 200;
/** Drops closer than this are one stop — the same building, give or take the pin. */
const STOP_MERGE_M = 15;
/** Above this many stops Google may need a minute, and the window says so. */
const SLOW_ABOVE_STOPS = 100;

type Pt = { lat: number; lng: number };

const pinOf = (lat: number | null, lng: number | null): Pt | null =>
  lat !== null && lng !== null ? { lat, lng } : null;
const senderPin = (o: RoutableOrder) => pinOf(o.senderLat, o.senderLng);
const dropPin = (o: RoutableOrder) => pinOf(o.receiverLat, o.receiverLng);

/** Great-circle distance in metres. Plenty accurate at the scale of one street. */
function metresBetween(a: Pt, b: Pt): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(h));
}

/**
 * Greedy grouping: each item joins the first group whose first member is within
 * `radiusM`, else starts its own. Items with no position are left out.
 */
function groupWithin(items: RoutableOrder[], at: (o: RoutableOrder) => Pt | null, radiusM: number) {
  const groups: { seed: Pt; members: RoutableOrder[] }[] = [];
  for (const item of items) {
    const p = at(item);
    if (!p) continue;
    const g = groups.find((x) => metresBetween(x.seed, p) <= radiusM);
    if (g) g.members.push(item);
    else groups.push({ seed: p, members: [item] });
  }
  return groups.map((g) => g.members);
}

/** The pickup most of the orders share, as a Start value; empty if none is pinned. */
function commonPickup(orders: RoutableOrder[]): AddressValue {
  const groups = groupWithin(orders, senderPin, PICKUP_MATCH_M);
  if (groups.length === 0) return EMPTY;
  const o = groups.reduce((a, b) => (b.length > a.length ? b : a))[0];
  return {
    line1: o.senderLine1,
    province: '',
    city: o.senderCity,
    postcode: '',
    lat: o.senderLat,
    lng: o.senderLng,
  };
}

/**
 * What the window opens with: the driver who already holds every order, and the
 * pickup most of them share. Only orders somebody can still take count: a finished
 * one keeps its driver, and one on the van needs no pickup.
 */
function suggest(orders: RoutableOrder[]): { driverId: string | null; start: AddressValue } {
  // Sorted for its own driver, an order is only left out when no driver could take it.
  const usable = orders.filter((o) => sortForRoute([o], o.driver?.id ?? null, null, NONE).included.length > 0);
  const owners = new Set(usable.map((o) => o.driver?.id ?? null));
  const waiting = usable.filter((o) => !isCollected(o.status));
  return {
    driverId: owners.size === 1 ? ([...owners][0] ?? null) : null,
    start: commonPickup(waiting.length > 0 ? waiting : usable),
  };
}

function placeOf(a: AddressValue): RoutePlaceInput | undefined {
  const pin = pinOf(a.lat, a.lng);
  return pin ? { ...pin, label: [a.line1, a.city, a.province].filter(Boolean).join(', ') || undefined } : undefined;
}

/** Each order the operator is asked to take, from whom and for whom. */
const movesOf = (sort: RouteSort, driverId: string | null) =>
  sort.fromDrivers.flatMap((g) => g.orders.map((o) => `${o.id}: ${g.driverId} > ${driverId}`));

/** No answer, one from a proxy, or a crash: the server may have saved the route all the same. */
const isUnknownOutcome = (err: Error) =>
  !(err instanceof ApiError) || (err.status >= 500 && ['REQUEST_FAILED', 'INTERNAL'].includes(err.code));

const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** One press of the button. */
interface Attempt {
  body: PlanRouteInput;
  /**
   * What was on screen. The lists change as soon as the server saves, which is
   * before its answer arrives, and would show a new route being made from Route 1.
   */
  seen: {
    orders: RoutableOrder[];
    driver: MapDriverDto | null;
    routes: RouteDto[];
    nextRouteNo: number | null;
  };
  /** It ended without a trustworthy answer. Only this very body is safe to send again. */
  lost: boolean;
}

interface CreateRouteModalProps {
  open: boolean;
  onClose: () => void;
  /** The selected orders in any state: the window sorts them and says what is left out. */
  orders: RoutableOrder[];
  /** Once the server has saved it. The window has already said so, late stops included. */
  onDone: (route: RouteDto) => void;
}

/**
 * Give the selected orders to one driver and plan their route, in one step. The
 * map and the consignments table open the same window.
 *
 * It asks the server for one thing that either happens as a whole or not at all,
 * and it shows beforehand what that is: which orders are assigned, which are taken
 * from another driver or route, and which cannot go. Start and driver are only
 * *suggested* from the selection; End is optional, because plenty of runs simply
 * finish at the last drop.
 */
export function CreateRouteModal({ open, ...props }: CreateRouteModalProps) {
  // Mounted per opening, so nothing is loaded or remembered while it is closed.
  return open ? <RouteWindow {...props} /> : null;
}

function RouteWindow({ orders, onClose, onDone }: Omit<CreateRouteModalProps, 'open'>) {
  const uid = useId();
  const qc = useQueryClient();
  const { flash } = useToast();
  const { plan } = useRouteActions();

  // Once, from the selection as it stands now: `orders` gets a new identity on
  // every refetch, and suggesting again would overwrite what the operator picked.
  const [suggested] = useState(() => suggest(orders));
  const [pickedDriver, setPickedDriver] = useState<string | null>(null);
  /** The route to add to; null for a new one. */
  const [targetId, setTargetId] = useState<string | null>(null);
  const [start, setStart] = useState(suggested.start);
  const [end, setEnd] = useState(EMPTY);
  /** Null until the operator chooses, so that a route's own choice is followed. */
  const [choice, setChoice] = useState<boolean | null>(null);
  /**
   * What the operator had in front of them when they ticked "Move 4 from Bilal". An
   * order that joins those later takes the tick away; one that drops out does not,
   * or the rest would be left behind unnoticed.
   */
  const [confirmed, setConfirmed] = useState(NO_MOVES);
  const [refused, setRefused] = useState(NONE);

  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const planning = attempt !== null && !attempt.lost;
  const retry = attempt !== null && attempt.lost;

  /* ------------------------------------------------------- driver and route */

  // Only on-shift drivers: the API refuses anyone else with a 409, and offering a
  // name that cannot be chosen is worse than a shorter list.
  const driversQuery = useMapDrivers();
  const shiftOf = useAlerts()?.openShiftOf;
  const available = useMemo(
    () => (driversQuery.data ?? []).filter((d) => d.active && d.onShift),
    [driversQuery.data],
  );
  const onShift = available.find((d) => d.id === (pickedDriver ?? suggested.driverId)) ?? null;
  const list = useDriverRoutes(onShift?.id ?? null);

  // A colleague's new or reordered route sends no message, so a list read earlier
  // may be out of date, and adding to an older version is refused.
  const onShiftId = onShift?.id;
  useEffect(() => {
    if (onShiftId) void qc.invalidateQueries({ queryKey: routeKey(onShiftId) });
  }, [onShiftId, qc]);

  const seen = attempt?.seen ?? {
    orders,
    driver: onShift,
    routes: list.routes,
    nextRouteNo: list.nextRouteNo,
  };
  const { driver } = seen;
  const driverId = driver?.id ?? null;
  const unfinished = seen.routes.filter((r) => r.status === 'ACTIVE');
  const target = unfinished.find((r) => r.id === targetId) ?? null;
  const meetDeadlines = choice ?? target?.meetDeadlines ?? true;

  /* --------------------------------------------------------------- the orders */

  const asked = useMemo(
    () => sortForRoute(seen.orders, driverId, targetId, refused),
    [seen.orders, driverId, targetId, refused],
  );
  const moves = movesOf(asked, driverId);
  const moveOthers = moves.length > 0 && moves.every((m) => confirmed.has(m));
  const sort = useMemo(
    () => (moveOthers ? sortForRoute(seen.orders, driverId, targetId, refused, true) : asked),
    [moveOthers, seen.orders, driverId, targetId, refused, asked],
  );

  /** Without a driver nothing is anybody else's yet: the whole selection that can go counts. */
  const counted = useMemo(
    () => (driverId ? sort.included : [...sort.included, ...sort.fromDrivers.flatMap((g) => g.orders)]),
    [driverId, sort],
  );
  const stopGroups = useMemo(() => groupWithin(counted, dropPin, STOP_MERGE_M), [counted]);
  const stops = stopGroups.length;
  const shared = stopGroups.filter((g) => g.length > 1).length;
  /** What Google is asked to order: an Add plans the route's unfinished stops again. */
  const planned = stops + (target?.stops.filter((s) => s.status !== 'DELIVERED').length ?? 0);

  /** Orders whose pickup is not at the route's Start — the plan collects nothing else. */
  const from = target ? target.start : pinOf(start.lat, start.lng);
  const offPickup = !from
    ? 0
    : sort.included.filter((o) => {
        const p = senderPin(o);
        return !isCollected(o.status) && p !== null && metresBetween(p, from) > PICKUP_MATCH_M;
      }).length;
  const goBack = target ? mustGoBackFor(target, sort.included) : 0;

  let missing: string | null = null;
  if (retry) missing = null;
  else if (!driver) missing = 'Pick a driver.';
  else if (list.isLoading) missing = `Reading ${driver.name}’s routes…`;
  else if (targetId && !target) missing = 'That route is no longer open. Pick another.';
  else if (!target && !placeOf(start)) missing = 'Set the Start.';
  else if (sort.included.length < (target ? 1 : 2)) {
    missing = target ? 'There is no order to add.' : 'A new route needs at least 2 orders.';
  }

  /* --------------------------------------------------------------------- run */

  /** After any change it is another request, so the next press gets its own key. */
  const change = (apply: () => void) => {
    setAttempt(null);
    setError(null);
    apply();
  };
  const pickTarget = (id: string | null) =>
    change(() => {
      setTargetId(id);
      setChoice(null);
      setRefused(NONE);
    });
  const pickDriver = (id: string) => {
    if (id === driverId) return;
    if (targetId) pickTarget(null);
    change(() => {
      setPickedDriver(id);
      // "Now with Bilal" is no reason once the route is for Bilal.
      setRefused(NONE);
    });
  };

  const submit = () => {
    if (!driver || missing || planning) return;
    const next: Attempt = {
      // The same body and key after a lost answer: the server then hands over the
      // route it saved, or saves it now, but never makes a second one.
      ...(attempt ?? {
        seen,
        body: {
          driverId: driver.id,
          consignmentIds: sort.included.map((o) => o.id),
          moveIds: sort.moveIds,
          ...(target
            ? { routeId: target.id, version: target.version }
            : { start: placeOf(start), end: placeOf(end) }),
          meetDeadlines,
          clientKey: newClientMessageId(),
        },
      }),
      lost: false,
    };
    setAttempt(next);
    setError(null);
    // Callbacks given to `mutate` stay silent once the window is gone, so leaving
    // the page while it plans does not throw the operator onto the map later.
    plan.mutate(next.body, {
      onSuccess: (route) => {
        const said = [`${routeName(route)} saved for ${route.driver.name}`, lateText(route.late), unplacedText(route.unplaced)];
        flash(said.filter(Boolean).join('. '));
        onDone(route);
      },
      onError: (err) => {
        if (isUnknownOutcome(err)) {
          setAttempt({ ...next, lost: true });
          setError('The server did not confirm, so the route may already be saved. Try again: it will not be made twice.');
          return;
        }
        setAttempt(null);
        const out = refusedOrders(err);
        if (out.size === 0) return setError(err.message);
        setRefused((before) => new Map([...before, ...out]));
        setError(
          `Nothing was saved, because ${count(out.size, 'order has', 'orders have')} changed. ` +
            `${out.size === 1 ? 'It is' : 'They are'} now under “cannot be included”: check, then try again.`,
        );
      },
    });
  };

  // Closing would lose the answer, and Esc is one key away during a long wait.
  const requestClose = () => {
    if (!planning) onClose();
  };

  // The button that had the focus was disabled while planning, so a keyboard user
  // is taken to what went wrong instead of being left nowhere.
  const problemRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) problemRef.current?.focus();
  }, [error]);

  let action = 'Assign & route';
  if (planning) action = 'Planning…';
  else if (retry) action = 'Try again';
  else if (target) action = `Add to ${routeName(target)}`;

  return (
    <Modal
      open
      onClose={requestClose}
      title="Assign & route"
      width={520}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div id={`${uid}-hint`} role="status" className="mr-auto min-w-0 text-xs text-muted-foreground tabular-nums">
            {planning
              ? planned > SLOW_ABOVE_STOPS && `Planning ${planned} stops, this can take a minute`
              : missing}
          </div>
          <Button variant="utility" size="sm" className="max-sm:h-9" onClick={requestClose} disabled={planning}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="max-sm:h-9"
            disabled={planning || missing !== null}
            aria-describedby={`${uid}-hint`}
            onClick={submit}
          >
            {action}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {error && (
          <p
            ref={problemRef}
            role="alert"
            tabIndex={-1}
            className="rounded-md bg-danger/5 px-3 py-2.5 text-xs text-danger outline-none"
          >
            {error}
          </p>
        )}

        <fieldset disabled={planning} className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Driver
              <span aria-hidden className="ml-0.5 text-danger">
                *
              </span>
            </span>

            {/* Capped from sm up only: on a phone the sheet body already scrolls,
                and a scroll box inside a scroll box is hard to drag through. */}
            <div className="flex flex-col gap-0.5 sm:max-h-[190px] sm:overflow-y-auto">
              {available.map((d) => {
                const selected = driverId === d.id;
                return (
                  <button
                    key={d.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => pickDriver(d.id)}
                    className={cn(
                      'ix-reset-btn flex items-center gap-2.5 rounded-md p-2 text-left transition-colors',
                      selected ? 'bg-accent' : 'hover:bg-muted',
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-3.5 shrink-0 place-items-center rounded-full border-2',
                        selected ? 'border-primary' : 'border-input',
                      )}
                    >
                      {selected && <span className="size-1.5 rounded-full bg-accent-mark" />}
                    </span>
                    <Avatar name={d.name} size={28} />
                    <span className="ix-clip flex-1 text-[13px] text-foreground">{d.name}</span>
                    {shiftOf?.get(d.id) && <DriverShiftTag shift={shiftOf.get(d.id)!} />}
                    <span className="shrink-0 text-[11px] text-muted-foreground">
                      {d.assignedCount} active
                    </span>
                  </button>
                );
              })}

              {available.length === 0 && (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  {driversQuery.isPending
                    ? 'Loading drivers…'
                    : driversQuery.data
                      ? 'No drivers are on shift — a route cannot be planned for someone who has gone home.'
                      : 'The driver list could not be loaded.'}
                </p>
              )}
              {driversQuery.isError && !driversQuery.data && (
                <Button size="sm" className="self-start" onClick={() => void driversQuery.refetch()}>
                  Load again
                </Button>
              )}
            </div>
          </div>

          {driver && list.error && (
            <Warning>{`${driver.name}’s routes could not be read, so the orders can only go on a new route.`}</Warning>
          )}
          {(unfinished.length > 0 || targetId) && (
            <Choices
              legend="Route"
              name={`${uid}-target`}
              value={targetId && !target ? null : (targetId ?? '')}
              onChange={(id) => pickTarget(id || null)}
              options={[
                { value: '', label: seen.nextRouteNo ? `New route (Route ${seen.nextRouteNo})` : 'New route' },
                ...unfinished.map((r) => ({
                  value: r.id,
                  label: `Add to ${routeName(r)} (${count(r.stops.length, 'stop')})`,
                })),
              ]}
            />
          )}

          <div className="flex flex-col gap-2 text-sm">
            <p className="text-xs text-muted-foreground tabular-nums">
              {[
                count(counted.length, 'order'),
                count(stops, 'stop'),
                shared > 0 && count(shared, 'shared address', 'shared addresses'),
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <Groups sort={sort} driverName={driver?.name ?? null} target={target} />
            {driver && moves.length > 0 && (
              <div className="flex flex-col gap-0.5">
                <Checkbox
                  checked={moveOthers}
                  disabled={planning}
                  onChange={(e) => {
                    const { checked } = e.target;
                    change(() => setConfirmed(checked ? new Set(moves) : NO_MOVES));
                  }}
                  label={`Move ${sort.fromDrivers.map((g) => `${g.orders.length} from ${g.name}`).join(' and ')} to ${driver.name}`}
                />
                {!moveOthers && (
                  <p className="pl-6 text-xs text-muted-foreground">Left out until you tick this.</p>
                )}
              </div>
            )}
            {sort.leftOut.length > 0 && <LeftOut orders={sort.leftOut} />}
            {goBack > 0 && <Warning>{`${driver?.name} must go back to collect ${goBack}.`}</Warning>}
          </div>

          <div className="flex flex-col gap-1.5">
            {target ? (
              <p className="text-xs text-muted-foreground">
                {`${routeName(target)} keeps its start${target.start.label ? ` (${target.start.label})` : ''} and its end. ` +
                  'Only stops that are not delivered yet are put in a new order.'}
              </p>
            ) : (
              <AddressField
                label="Start — where the driver collects"
                tone="pickup"
                value={start}
                onSave={(a) => change(() => setStart(a))}
              />
            )}
            {offPickup > 0 && (
              <Warning>
                {`${count(offPickup, 'order is', 'orders are')} collected somewhere else — the route assumes everything is collected at the Start.`}
              </Warning>
            )}
          </div>

          {!target && (
            <div className="flex flex-col gap-1.5">
              <AddressField
                label="End (optional)"
                tone="drop"
                optional
                value={end}
                onSave={(a) => change(() => setEnd(a))}
              />
              <p className="text-[11px] text-muted-foreground">Leave empty to finish at the last delivery.</p>
            </div>
          )}

          <Choices
            legend="Order of the stops"
            name={`${uid}-choice`}
            value={meetDeadlines ? 'deadlines' : 'fastest'}
            onChange={(v) => change(() => setChoice(v === 'deadlines'))}
            options={[
              {
                value: 'deadlines',
                label: 'Meet delivery times',
                about: 'Meets the Deliver before times first, then takes the least driving time.',
              },
              {
                value: 'fastest',
                label: 'Fastest route',
                about: 'Ignores delivery times and takes the least driving time.',
              },
            ]}
          />
        </fieldset>
      </div>
    </Modal>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return <p className="rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">{children}</p>;
}

/** What happens to the orders that can go. Those of another driver have their own tick. */
function Groups({
  sort,
  driverName,
  target,
}: {
  sort: RouteSort;
  driverName: string | null;
  target: RouteDto | null;
}) {
  const lines = [
    sort.assign.length > 0 &&
      `${sort.assign.length} unassigned${driverName ? `, will be assigned to ${driverName}` : ''}`,
    sort.mine.length > 0 && `${sort.mine.length} already with ${driverName}`,
    target && sort.onTarget.length > 0 && `${sort.onTarget.length} already on ${routeName(target)}`,
    ...sort.fromRoutes.map((g) => `Move ${g.orders.length} from ${routeName(g.route)}`),
    // Before a driver is picked it is only who has them; nobody is asked to move anything.
    ...(driverName ? [] : sort.fromDrivers.map((g) => `${g.orders.length} with ${g.name}`)),
  ].filter((line) => typeof line === 'string');
  if (lines.length === 0) return null;
  return (
    <ul aria-label="Orders" className="flex flex-col gap-0.5">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

/** Named one by one: "some cannot be routed" gives an operator nothing to go and fix. */
function LeftOut({ orders }: { orders: RouteSort['leftOut'] }) {
  const uid = useId();
  return (
    <div className="flex flex-col gap-1 rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
      <p id={uid} className="font-medium">
        {`${orders.length} cannot be included`}
      </p>
      {/* Focusable, because a long list has to scroll from the keyboard too. */}
      <ul aria-labelledby={uid} tabIndex={0} className="flex max-h-32 flex-col gap-1 overflow-y-auto">
        {orders.map(({ order, reason }) => (
          <li key={order.id}>
            <span className="font-semibold">{mainNumber(order)}</span>: {reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Choices({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  /** Null when none of the options is chosen. */
  value: string | null;
  options: { value: string; label: string; about?: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-1.5">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex items-start gap-2 text-sm pointer-coarse:min-h-9">
          <input
            type="radio"
            name={name}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
            className="mt-1 size-3.5 shrink-0 accent-primary"
          />
          <span className="flex min-w-0 flex-col">
            {o.label}
            {o.about && <span className="text-xs text-muted-foreground">{o.about}</span>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}
