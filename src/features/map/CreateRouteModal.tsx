import { useEffect, useMemo, useState } from 'react';
import { Avatar, Button, Icon, Modal } from '@/ui';
import { cn } from '@/lib/utils';
import type { MapDriverDto, MapPinDto } from '@/lib/api';
import { AddressField, type AddressValue } from '@/features/tasks/components/AddressAutocomplete';

/**
 * Assign the lassoed tasks to one driver and plan their run, in one step.
 *
 * Three inputs, and the asymmetry between them is the design: **start is mandatory**
 * because a route has to begin somewhere and the depot is where the driver collects
 * everything; **end is optional** because plenty of runs simply finish at the last
 * drop; **driver is mandatory** because a plan with no owner is not a plan.
 *
 * Start and driver are only *suggested* from the selection — the most common pickup,
 * and the driver who already holds every order — and the operator may change both.
 * Saving assigns whatever is still unassigned, saves the plan, and the page then
 * opens that driver on the DRIVERS tab.
 */

const EMPTY: AddressValue = { line1: '', province: '', city: '', postcode: '', lat: null, lng: null };

/** Pickups closer than this count as "the same place" as the Start. */
const PICKUP_MATCH_M = 200;
/** Drops closer than this are one stop — the same building, give or take the pin. */
const STOP_MERGE_M = 15;
/**
 * Mirrors the backend's ROUTE_MAX_STOPS: Google Route Optimization orders up to 100 stops.
 * (A backend without it configured still caps at 25 and answers with its own 400.)
 */
const ROUTE_MAX_STOPS = 100;

const pinned = (a: AddressValue) => a.lat !== null && a.lng !== null;

type Pt = { lat: number; lng: number };

const senderPin = (t: MapPinDto): Pt | null =>
  t.senderLat !== null && t.senderLng !== null ? { lat: t.senderLat, lng: t.senderLng } : null;

const dropPin = (t: MapPinDto): Pt | null =>
  t.receiverLat !== null && t.receiverLng !== null ? { lat: t.receiverLat, lng: t.receiverLng } : null;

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
function groupWithin(items: MapPinDto[], at: (t: MapPinDto) => Pt | null, radiusM: number) {
  const groups: { seed: Pt; members: MapPinDto[] }[] = [];
  for (const item of items) {
    const p = at(item);
    if (!p) continue;
    const g = groups.find((x) => metresBetween(x.seed, p) <= radiusM);
    if (g) g.members.push(item);
    else groups.push({ seed: p, members: [item] });
  }
  return groups.map((g) => g.members);
}

/** The pickup most of the selection shares, as a Start value; empty if none is pinned. */
function commonPickup(tasks: MapPinDto[]): AddressValue {
  const groups = groupWithin(tasks, senderPin, PICKUP_MATCH_M);
  if (groups.length === 0) return EMPTY;
  const t = groups.reduce((a, b) => (b.length > a.length ? b : a))[0];
  return {
    line1: t.senderLine1,
    province: '',
    city: t.senderCity,
    postcode: '',
    lat: t.senderLat,
    lng: t.senderLng,
  };
}

interface CreateRouteModalProps {
  open: boolean;
  onClose: () => void;
  /** The lassoed tasks; any without a delivery pin are left out of the route. */
  tasks: MapPinDto[];
  drivers: MapDriverDto[];
  onSave: (input: {
    driverId: string;
    consignmentIds: string[];
    start: { lat: number; lng: number; label?: string };
    end?: { lat: number; lng: number; label?: string };
  }) => void;
  pending?: boolean;
  error?: string | null;
}

export function CreateRouteModal({
  open,
  onClose,
  tasks,
  drivers,
  onSave,
  pending,
  error,
}: CreateRouteModalProps) {
  const [start, setStart] = useState<AddressValue>(EMPTY);
  const [end, setEnd] = useState<AddressValue>(EMPTY);
  const [driverId, setDriverId] = useState<string | null>(null);

  // Only on-shift drivers: the API refuses anyone else with a 409, and offering a
  // name that cannot be chosen is worse than a shorter list.
  const available = useMemo(
    () => drivers.filter((d) => d.active && d.onShift),
    [drivers],
  );

  const unpinned = useMemo(() => tasks.filter((t) => dropPin(t) === null), [tasks]);
  const routableTasks = useMemo(() => tasks.filter((t) => dropPin(t) !== null), [tasks]);
  const routable = routableTasks.length;

  useEffect(() => {
    if (!open) return;
    setStart(commonPickup(routableTasks));
    setEnd(EMPTY);
    // Preselected only when the whole selection already belongs to one driver
    // who can still take work.
    const owners = new Set(routableTasks.map((t) => t.driver?.id ?? null));
    const only = owners.size === 1 ? [...owners][0] : null;
    setDriverId(only && available.some((d) => d.id === only) ? only : null);
    // Seeded once per opening, from the selection as it stands then. `tasks`
    // gets a new identity on every pins refetch, and re-seeding on that would
    // overwrite whatever the operator has since picked.
  }, [open]);

  /** Orders whose pickup is not at the CURRENT Start — the plan collects nothing else. */
  const offPickup = useMemo(() => {
    if (start.lat === null || start.lng === null) return 0;
    const s = { lat: start.lat, lng: start.lng };
    return routableTasks.filter((t) => {
      const p = senderPin(t);
      return p !== null && metresBetween(p, s) > PICKUP_MATCH_M;
    }).length;
  }, [routableTasks, start.lat, start.lng]);

  const stopGroups = useMemo(
    () => groupWithin(routableTasks, dropPin, STOP_MERGE_M),
    [routableTasks],
  );
  const stops = stopGroups.length;
  const shared = stopGroups.filter((g) => g.length > 1).length;
  const tooManyStops = stops > ROUTE_MAX_STOPS;

  // Unassigned orders are fine — saving assigns them. Someone else's are not.
  const otherDriver = driverId
    ? routableTasks.filter((t) => t.driver !== null && t.driver.id !== driverId).length
    : 0;

  const canSave =
    pinned(start) &&
    !!driverId &&
    routable >= 2 &&
    !tooManyStops &&
    otherDriver === 0 &&
    !pending;

  const labelOf = (a: AddressValue) =>
    [a.line1, a.province, a.city].filter(Boolean).join(', ') || undefined;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Assign & route"
      width={520}
      footer={
        <>
          <Button
            variant="utility"
            size="sm"
            className="max-sm:h-9"
            onClick={onClose}
            disabled={pending}
          >
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="max-sm:h-9"
            disabled={!canSave}
            onClick={() =>
              driverId &&
              onSave({
                driverId,
                consignmentIds: routableTasks.map((t) => t.id),
                start: { lat: start.lat as number, lng: start.lng as number, label: labelOf(start) },
                end: pinned(end)
                  ? { lat: end.lat as number, lng: end.lng as number, label: labelOf(end) }
                  : undefined,
              })
            }
          >
            {pending ? 'Working…' : 'Assign & route'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-sm text-muted-foreground">
            Unassigned orders are given to the chosen driver, then the {routable}{' '}
            deliver{routable === 1 ? 'y is' : 'ies are'} ordered for the shortest driving time,
            starting from the Start.
          </p>
          <p className="text-xs text-muted-foreground tabular-nums">
            {stops} stop{stops === 1 ? '' : 's'}
            {shared > 0 && ` · ${shared} shared address${shared === 1 ? '' : 'es'}`} · max{' '}
            {ROUTE_MAX_STOPS}
          </p>
        </div>

        {tooManyStops && (
          <p className="rounded-md bg-danger/5 px-3 py-2.5 text-xs text-danger">
            Too many stops — split into two routes (max {ROUTE_MAX_STOPS}).
          </p>
        )}

        {unpinned.length > 0 && (
          // Named, not counted: with fifty selected, "some cannot be routed" gives
          // an operator nothing to go and fix.
          <p className="rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
            {unpinned.length} selected order{unpinned.length === 1 ? ' has' : 's have'} no delivery
            pin and will be left out: {unpinned.map((t) => t.orderNo).join(', ')}
          </p>
        )}

        <div className="flex flex-col gap-1.5">
          <AddressField
            label="Start — where the driver collects"
            tone="pickup"
            value={start}
            onSave={setStart}
          />
          {offPickup > 0 && (
            <p className="rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
              {offPickup} order{offPickup === 1 ? ' is' : 's are'} collected somewhere else — the
              route assumes everything is collected at the Start.
            </p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <AddressField label="End (optional)" tone="drop" value={end} onSave={setEnd} />
          <p className="text-[11px] text-muted-foreground">
            Leave empty to finish at the last delivery.
          </p>
        </div>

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
                  onClick={() => setDriverId(d.id)}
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
                    {selected && <span className="size-1.5 rounded-full bg-primary" />}
                  </span>
                  <Avatar name={d.name} size={28} />
                  <span className="ix-clip flex-1 text-[13px] text-foreground">{d.name}</span>
                  <span className="shrink-0 text-[11px] text-muted-foreground">
                    {d.assignedCount} active
                  </span>
                </button>
              );
            })}

            {available.length === 0 && (
              <p className="px-2 py-3 text-xs text-muted-foreground">
                No drivers are on shift — a route cannot be planned for someone who has gone home.
              </p>
            )}
          </div>

          {otherDriver > 0 && (
            <p className="rounded-md bg-danger/5 px-3 py-2.5 text-xs text-danger">
              {otherDriver} order{otherDriver === 1 ? ' belongs' : 's belong'} to another driver —
              unassign {otherDriver === 1 ? 'it' : 'them'} or pick that driver
            </p>
          )}
        </div>

        {error && (
          <p className="rounded-md bg-danger/5 px-3 py-2.5 text-xs text-danger">{error}</p>
        )}

        <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
          <Icon name="clock" size={12} className="mt-px shrink-0" />
          Ordered by driving time on static road speeds — not live traffic, and delivery time
          windows are not taken into account.
        </p>
      </div>
    </Modal>
  );
}
