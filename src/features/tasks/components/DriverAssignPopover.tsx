/**
 * Driver assignment — serves BOTH the single-row driver cell and the bulk toolbar
 * (the "N task/s" count reflects which).
 *
 * For a single order it becomes a side-by-side: the list ranked by driving time to
 * that order's pickup, and a map of the same drivers around it. Both panes render
 * one array from one request, which is what lets selection be two-way and stops the
 * two halves ever disagreeing.
 *
 * The map is a PANE, not a stacked modal, on purpose: Leaflet's panes sit at
 * z-index 200–700 and beat Radix's 50, so a dialog opened over a map lands behind
 * it. Sitting inside the same dialog sidesteps that entirely — and seeing "8 min"
 * beside where the driver actually is happens to be the decision being made.
 *
 * The ranking is a SNAPSHOT taken when the picker opens, not a live feed: it shows
 * its age and a Refresh button, and a refresh keeps the rows in the order the
 * operator has already been reading (see useNearestDrivers for why it stopped
 * polling).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Avatar, Button, Icon, Modal } from '@/ui';
import { cn } from '@/lib/utils';
import { formatDistance } from '@/domain/trail';
import type { DriverRouteDto, NearestDriverDto } from '@/lib/api';
import { DriverShiftTag } from '@/components/DriverShiftTag';
import { useAlerts } from '@/store/alertsContext';
import { useDrivers } from '../hooks/useDrivers';
import { useNearestDrivers } from '../hooks/useNearestDrivers';
import { useDriverRoute } from '../hooks/useDriverRoute';
import { DriverProximityMap } from './DriverProximityMap';

interface DriverAssignPopoverProps {
  open: boolean;
  onClose: () => void;
  taskCount: number;
  /**
   * The order being assigned. Present only for a single assignment — with several
   * selected there is no one pickup to measure against, so the ranking and the map
   * both switch off.
   */
  consignmentId?: string | null;
  /** Driver id, not name — the API keys assignment by id. */
  currentDriverId?: string | null;
  onAssign: (driverId: string) => void;
  /** True while the assign request is in flight. */
  pending?: boolean;
  /**
   * Why this order can no longer take a driver (it has started moving). The picker
   * still opens so the roster can be looked at, but nothing can be assigned, and
   * no paid drive-time ranking is fetched for it.
   */
  lockedReason?: string | null;
}

/** One list row, whichever source it came from. */
interface Row {
  id: string;
  name: string;
  code: string;
  load: number;
  durationS: number | null;
  distanceM: number | null;
  /** We have a measured position for this driver. */
  ranked: boolean;
  /** Not clocked on — shown for context, but cannot be picked. */
  offShift: boolean;
  staleSeconds: number | null;
}

/** How often the snapshot's "as of …" age is re-read while the picker is open. */
const AGE_TICK_MS = 5_000;

/** The remembered display order, and which order it was remembered for. */
interface FrozenOrder {
  consignmentId: string | null;
  ids: string[];
}

export function DriverAssignPopover({
  open,
  onClose,
  taskCount,
  consignmentId,
  currentDriverId,
  pending,
  onAssign,
  lockedReason,
}: DriverAssignPopoverProps) {
  const roster = useDrivers().filter((d) => d.active);
  const [pick, setPick] = useState<string | null>(null);

  // Several orders have no single pickup to measure against, so the ranking and
  // the map switch off — but assigning them is now a real operation, served by
  // /assign-bulk with per-order results.
  const bulk = taskCount > 1;
  const single = !bulk && !!consignmentId && !lockedReason;

  // Hooks run unconditionally and gate internally — a conditional call would change
  // the hook count between renders.
  const nearest = useNearestDrivers(single ? (consignmentId as string) : null, open && single);

  // The road line for whoever is selected. One call per selection, not per driver —
  // the routing engine returns geometry for one pair at a time, which is why the
  // ranking and the line come from different endpoints. Like the ranking it is a
  // snapshot: it moves only on a new selection or a Refresh.
  const { route, isLoading: routeLoading } = useDriverRoute(
    open && single ? (consignmentId as string) : null,
    pick,
  );

  const queryClient = useQueryClient();

  useEffect(() => {
    if (open) {
      setPick(currentDriverId ?? null);
    }
  }, [open, currentDriverId]);

  /*
   * Freeze the row ORDER for one opening of the picker.
   *
   * Re-sorting under the operator's cursor is how the wrong driver gets assigned:
   * they reach for the top row, the list reshuffles by itself, and the click lands
   * on another driver. So the order only ever changes when the operator asks for it:
   * opening the picker ranks, and pressing Refresh ranks again from the new
   * snapshot, so whoever is nearest now goes to the top. Nothing else re-sorts.
   * Closing the picker or switching order forgets it, so every opening ranks afresh.
   */
  const orderRef = useRef<FrozenOrder>({ consignmentId: null, ids: [] });
  /**
   * Set by Refresh to the age of the snapshot on screen: the first newer snapshot
   * re-ranks the list. A failed refetch brings no newer one, so the order holds.
   */
  const rerankAfter = useRef<number | null>(null);

  useEffect(() => {
    if (!open) {
      orderRef.current = { consignmentId: null, ids: [] };
      rerankAfter.current = null;
    }
  }, [open]);

  const ordered = useMemo<NearestDriverDto[]>(() => {
    const incoming = nearest.rows;
    if (incoming.length === 0) return incoming;

    const forId = consignmentId ?? null;
    const frozen = orderRef.current;
    const refreshed =
      rerankAfter.current !== null && nearest.dataUpdatedAt > rerankAfter.current;
    if (frozen.ids.length === 0 || frozen.consignmentId !== forId || refreshed) {
      orderRef.current = { consignmentId: forId, ids: incoming.map((d) => d.driverId) };
      rerankAfter.current = null;
      return incoming;
    }

    const place = new Map(frozen.ids.map((id, i) => [id, i]));
    // Array#sort is stable, so newcomers keep the server's order among themselves.
    const sorted = [...incoming].sort(
      (a, b) =>
        (place.get(a.driverId) ?? Number.MAX_SAFE_INTEGER) -
        (place.get(b.driverId) ?? Number.MAX_SAFE_INTEGER),
    );

    // Remember newcomers, so they keep their appended place on the next refresh.
    for (const d of sorted) {
      if (!place.has(d.driverId)) frozen.ids.push(d.driverId);
    }
    return sorted;
  }, [nearest.rows, nearest.dataUpdatedAt, consignmentId]);

  /** A measured answer is on screen — the thing an age and a Refresh are about. */
  const hasSnapshot =
    open && single && nearest.meta !== null && nearest.dataUpdatedAt > 0;

  /**
   * Take a new snapshot — the only way one is taken once the picker is open — and
   * rank the list again from it. The selected driver's road line starts where they
   * were, so it is redrawn from where they are now. Selection is a driver id, so it
   * stays on the same driver even when that driver moves up or down the list.
   */
  const refresh = () => {
    rerankAfter.current = nearest.dataUpdatedAt;
    void nearest.refetch();
    void queryClient.invalidateQueries({
      queryKey: ['consignments', 'driver-route', consignmentId],
    });
  };

  /*
   * Merge the ranked list with the rest of the roster.
   *
   * The endpoint returns ONLY on-shift drivers, because that mirrors what the
   * assign call will accept. But a list that silently shrinks from eight names to
   * two reads as broken, so anyone missing from it is shown greyed and unselectable
   * with the reason. Roster minus ranked is exactly the off-shift set.
   */
  const rows = useMemo<Row[]>(() => {
    if (!single || nearest.meta === null) {
      return roster.map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
        load: d.load,
        durationS: null,
        distanceM: null,
        ranked: false,
        offShift: false,
        staleSeconds: null,
      }));
    }

    const onShift = new Set(ordered.map((d) => d.driverId));

    const measured: Row[] = ordered.map((d) => ({
      id: d.driverId,
      name: d.name,
      code: d.code ?? '',
      load: d.activeLoad,
      durationS: d.durationS,
      distanceM: d.distanceM,
      ranked: d.ranked,
      offShift: false,
      staleSeconds: d.staleSeconds,
    }));

    const away: Row[] = roster
      .filter((d) => !onShift.has(d.id))
      .map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
        load: d.load,
        durationS: null,
        distanceM: null,
        ranked: false,
        offShift: true,
        staleSeconds: null,
      }));

    return [...measured, ...away];
  }, [single, nearest.meta, ordered, roster]);

  /**
   * The green 1-based badge, numbered down the list AS DISPLAYED — not the server's
   * rank — and only for drivers we could measure (the rest have no pin). The map is
   * handed this same map, so the "1" on a pin is always the "1" in the list, even
   * after a Refresh has measured them in a different order.
   */
  const rankOf = useMemo(() => {
    const map = new Map<string, number>();
    let n = 0;
    for (const r of rows) if (r.ranked) map.set(r.id, ++n);
    return map;
  }, [rows]);

  const maxLoad = Math.max(1, ...rows.map((r) => r.load));
  const selectedRow = rows.find((r) => r.id === pick) ?? null;
  const canAct = !lockedReason && !!pick && !selectedRow?.offShift;
  const showMap = single && !!nearest.meta;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Assign Driver"
      width={showMap ? 960 : 420}
      footer={
        <>
          <Button variant="utility" size="sm" className="max-md:h-9" onClick={onClose}>
            Cancel
          </Button>
          <div className="flex gap-2">
            {canAct && (
              <Button
                variant="primary"
                size="sm"
                className="max-md:h-9"
                disabled={pending}
                onClick={() => pick && onAssign(pick)}
              >
                {pending ? 'Assigning…' : 'Assign'}
              </Button>
            )}
          </div>
        </>
      }
    >
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        <span>
          {taskCount} task{taskCount === 1 ? '' : 's'}
        </span>
        {nearest.meta && (
          <span className="text-[12px]">
            · ranked by drive time to {nearest.meta.pickup.city}
          </span>
        )}
        {hasSnapshot && (
          <>
            <SnapshotAge at={nearest.dataUpdatedAt} />
            <Button
              variant="ghost"
              size="sm"
              disabled={nearest.isFetching}
              onClick={refresh}
            >
              {nearest.isFetching ? 'Refreshing…' : 'Refresh'}
            </Button>
          </>
        )}
      </div>

      {lockedReason && (
        <p role="status" className="mb-3 rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
          {lockedReason}
        </p>
      )}

      {bulk && (
        <p className="mb-3 rounded-md bg-muted px-3 py-2.5 text-xs text-muted-foreground">
          {taskCount} orders will be assigned to one driver. Any that can&apos;t be — already
          collected, or moved on — are reported afterwards and the rest still go through.
        </p>
      )}

      {nearest.unmappable && (
        <p className="mb-3 rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
          This order&apos;s pickup has no map pin, so drivers can&apos;t be ranked by distance.
          Edit the order and set the pickup location to see drive times here.
        </p>
      )}

      {/* Never let a straight-line number pass for a driving one: it ignores the
          canal, the railway and every one-way street. */}
      {nearest.meta?.source === 'straight-line' && (
        <p className="mb-3 rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning">
          {nearest.meta.warning ??
            'Routing engine unavailable — distances are straight-line, not driving distance.'}
        </p>
      )}

      {nearest.error && (
        <p className="mb-3 rounded-md bg-danger/5 px-3 py-2.5 text-xs text-danger">
          {nearest.error.message}
        </p>
      )}

      {/* Below lg the panes stack with the list first: choosing a driver is the
          task, the map is supporting context. The list keeps its natural height
          there and the sheet body scrolls, rather than nesting a second scroller. */}
      <div className={cn('grid gap-4', showMap && 'lg:grid-cols-[340px_1fr]')}>
        <div
          className={cn(
            'flex flex-col gap-0.5',
            showMap && 'lg:max-h-[420px] lg:overflow-y-auto lg:pr-1',
          )}
        >
          {nearest.isLoading && (
            <p className="px-2 py-3 text-xs text-muted-foreground">Measuring drive times…</p>
          )}

          {rows.map((d) => (
            <DriverRow
              key={d.id}
              row={d}
              rank={rankOf.get(d.id) ?? null}
              selected={pick === d.id}
              maxLoad={maxLoad}
              showTimes={single && !!nearest.meta}
              onSelect={() => !d.offShift && setPick(d.id)}
            />
          ))}

          {rows.length === 0 && !nearest.isLoading && (
            <p className="px-2 py-3 text-xs text-muted-foreground">
              No drivers are on shift right now.
            </p>
          )}
        </div>

        {showMap && nearest.meta && (
          <div className="flex min-w-0 flex-col gap-3">
            <div className="h-[240px] sm:h-[280px] lg:h-[300px]">
              <DriverProximityMap
                pickup={nearest.meta.pickup}
                drivers={ordered}
                selectedId={pick}
                onSelect={setPick}
                rankOf={rankOf}
                route={route?.available ? route.points : null}
              />
            </div>
            <RouteNote
              selected={!!pick}
              loading={routeLoading}
              route={route}
              offShift={!!selectedRow?.offShift}
            />
            <SelectedDriver row={selectedRow} />
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */

/** The customer shift they have open: only to know, they can still be picked. */
function ShiftMark({ driverId }: { driverId: string }) {
  const shift = useAlerts()?.openShiftOf.get(driverId);
  return shift ? (
    <span className="mt-1 flex">
      <DriverShiftTag shift={shift} />
    </span>
  ) : null;
}

function DriverRow({
  row,
  rank,
  selected,
  maxLoad,
  showTimes,
  onSelect,
}: {
  row: Row;
  rank: number | null;
  selected: boolean;
  maxLoad: number;
  showTimes: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onSelect}
      disabled={row.offShift}
      title={row.offShift ? 'Off shift — they must clock on before taking work' : undefined}
      className={cn(
        'ix-reset-btn flex items-center gap-2.5 rounded-md p-2 text-left transition-colors',
        selected ? 'bg-accent' : 'hover:bg-muted',
        // Presentation only — the backend refuses an off-shift assignment with a
        // 409 regardless of what this button does.
        row.offShift && 'cursor-not-allowed opacity-55 hover:bg-transparent',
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

      <span className="relative shrink-0">
        <Avatar name={row.name} size={30} />
        {rank !== null && (
          <span className="absolute -right-1 -top-1 grid size-4 place-items-center rounded-full bg-success-fill text-[9px] font-bold text-on-accent">
            {rank}
          </span>
        )}
      </span>

      <div className="flex min-w-0 flex-1 flex-col">
        <span className="ix-clip text-[13px] text-foreground">{row.name}</span>

        <div className="mt-1 flex items-center gap-1.5">
          <span className="inline-block h-[5px] w-[54px] shrink-0 overflow-hidden rounded-full bg-muted">
            <span
              className="block h-full bg-chart-created"
              style={{ width: `${(row.load / maxLoad) * 100}%` }}
            />
          </span>
          <span className="text-[11px] text-muted-foreground">{row.load} active</span>
        </div>
        <ShiftMark driverId={row.id} />
      </div>

      {showTimes && (
        <div className="shrink-0 text-right">
          {row.offShift ? (
            <span className="text-[11px] text-muted-foreground">Off shift</span>
          ) : row.ranked ? (
            <>
              <div className="text-[13px] font-semibold tabular-nums text-foreground">
                {row.durationS === null ? '—' : formatEta(row.durationS)}
              </div>
              <div className="text-[11px] tabular-nums text-muted-foreground">
                {row.distanceM === null ? '' : formatDistance(row.distanceM)}
              </div>
            </>
          ) : (
            <span className="text-[11px] text-muted-foreground">No location</span>
          )}
        </div>
      )}
    </button>
  );
}

/**
 * How old the ranking on screen is. Nothing refreshes it by itself, so its age is
 * the honest thing to show. The small clock lives here, not in the picker, so a tick
 * re-renders one span rather than the list and the map — and it runs only while
 * this is mounted, which is only while the picker is open with a snapshot.
 */
function SnapshotAge({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), AGE_TICK_MS);
    return () => clearInterval(t);
  }, []);

  // A refresh can land between ticks, leaving `now` behind `at`: that is "just now".
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  return <span className="text-[12px]">· as of {ago(seconds)}</span>;
}

/**
 * Why there is no line, when there isn't one.
 *
 * A missing polyline is indistinguishable from a bug unless something says
 * otherwise, and the backend already returns a machine-readable reason precisely so
 * this can be specific: "not reporting yet" is a different action for an operator
 * than "routing engine down".
 *
 * Silent when the line is there — the map is the answer at that point, and the
 * distance and time are already on the row and the card.
 */
function RouteNote({
  selected,
  loading,
  route,
  offShift,
}: {
  selected: boolean;
  loading: boolean;
  route: DriverRouteDto | null;
  offShift: boolean;
}) {
  if (!selected || offShift) return null;
  if (loading) {
    return <p className="text-[11px] text-muted-foreground">Working out the route…</p>;
  }
  if (!route || route.available) return null;

  return (
    <p className="text-[11px] text-warning">
      {route.warning ?? 'No route available for this driver'}
    </p>
  );
}

/**
 * The selected driver, expanded.
 *
 * There is no photo column on `drivers`, so the avatar is initials. Adding real
 * photos means a column plus an upload path — deliberately not done here.
 */
function SelectedDriver({ row }: { row: Row | null }) {
  if (!row) {
    return (
      <div className="grid min-h-[76px] place-items-center rounded-xl border border-dashed border-border bg-muted/30 px-3 text-center text-xs text-muted-foreground">
        Pick a driver from the list, or tap one on the map.
      </div>
    );
  }

  return (
    <div className="flex min-h-[76px] items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5">
      <Avatar name={row.name} size={42} />

      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="ix-clip text-sm font-semibold text-foreground">{row.name}</span>
        <span className="text-[11px] text-muted-foreground">
          {row.code || 'No code'} · {row.load} active job{row.load === 1 ? '' : 's'}
          {row.staleSeconds !== null && ` · seen ${ago(row.staleSeconds)}`}
        </span>
      </div>

      <div className="shrink-0 text-right">
        {row.offShift ? (
          <span className="text-[11px] text-muted-foreground">Off shift</span>
        ) : row.ranked ? (
          <>
            <div className="text-base font-semibold tabular-nums text-foreground">
              {row.durationS === null ? '—' : formatEta(row.durationS)}
            </div>
            <div className="flex items-center justify-end gap-1 text-[11px] tabular-nums text-muted-foreground">
              <Icon name="pin" size={11} />
              {row.distanceM === null ? 'distance unknown' : `${formatDistance(row.distanceM)} away`}
            </div>
          </>
        ) : (
          <span className="text-[11px] text-muted-foreground">Not reporting</span>
        )}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */

/** Drive time, rounded the way someone reads it off a screen. */
function formatEta(seconds: number): string {
  const mins = Math.round(seconds / 60);
  if (mins < 1) return '<1 min';
  if (mins < 60) return `${mins} min`;
  const hours = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest}m`;
}

function ago(seconds: number): string {
  if (seconds < 10) return 'just now';
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  return `${Math.round(mins / 60)}h ago`;
}
