import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { ConfirmDialog, Icon, IconButton } from '@/ui';
import { useToast } from '@/components/Toast';
import { canAssignDriver, isClosedOff, isOpenStatus } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import { nameSome } from '@/domain/format';
import type { DriverLatestDto, MapPinDto, RouteDto, RouteOptimiseDto } from '@/lib/api';
import { MapCanvas } from '@/components/map/MapCanvas';
import { FitBounds } from '@/components/map/FitBounds';
import { InvalidateOnResize } from '@/components/map/InvalidateOnResize';
import { RectangleSelect } from '@/components/map/RectangleSelect';
import { TrafficLayer, TRAFFIC_REFRESH_MS } from '@/components/map/TrafficLayer';
import { DriverLayer } from './DriverLayer';
import { SelectionBar } from './SelectionBar';
import { CreateRouteModal } from './CreateRouteModal';
import { RouteLayer } from './RouteLayer';
import { RoutePanel } from './sidebar/RoutePanel';
import { RouteTabs } from './sidebar/RouteTabs';
import { useDriverRoutes, useRouteActions } from './hooks/usePlannedRoute';
import { ViewTaskModal } from '@/features/tasks/components/ViewTaskModal';
import { TaskCardModal } from '@/features/tasks/components/TaskCardModal';
import { ChangeStatusModal } from '@/features/tasks/components/ChangeStatusModal';
import { DriverAssignPopover } from '@/features/tasks/components/DriverAssignPopover';
import { DriverLocationModal } from '@/features/tasks/components/DriverLocationModal';
import { useTask } from '@/features/tasks/hooks/useTasks';
import { useTaskActions } from '@/features/tasks/hooks/useTaskActions';
import { useMapDrivers, useMapPins } from './hooks/useMapData';
import { useDriverPositions } from './hooks/useDriverPositions';
import {
  activeRoute,
  boundsOf,
  colourMode,
  frameIntent,
  initialMapView,
  mapPinsFor,
  selectedPins,
  mapViewReducer,
  otherRouteStops,
  plotAt,
  plottable,
  visiblePins,
  type PlotEnd,
  type TaskTab,
} from './state/mapView';
import { groupByCoord, groupOf } from './pins/grouping';
import { endGlyph, pinColour } from './pins/pinIcon';
import { PinLayer } from './pins/PinLayer';
import { MapSidebar } from './sidebar/MapSidebar';
import { MapFilterBar } from './MapFilterBar';
import { PinWidgetLayer } from './widget/PinWidgetLayer';
import { TaskWidget } from './widget/TaskWidget';
import { DriverWidget } from './widget/DriverWidget';

const COLOUR_PREF_KEY = 'innovo.map.colourByDriver';
const PLOT_END_PREF_KEY = 'innovo.map.plotEnd';
const PLOT_ENDS: PlotEnd[] = ['delivery', 'pickup'];
const TRAFFIC_PREF_KEY = 'innovo.map.traffic';
const DRIVERS_PREF_KEY = 'innovo.map.drivers';
const TASK_TAB_VALUES: TaskTab[] = ['unassigned', 'assigned', 'completed'];

/**
 * The dispatch map.
 *
 * One request (`/api/map/pins`) feeds the map, the sidebar and the widget; tab
 * switching, driver filtering and search are pure functions over that one array,
 * so the badges can never disagree with the rows. The view state and its rules
 * live in `state/mapView.ts` and are unit-tested there.
 */
export function MapPage() {
  const [params, setParams] = useSearchParams();
  // The driver's pin clicked on the dashboard. Kept, because the effect below rewrites the address and drops it.
  const { state: from } = useLocation();
  const [clicked] = useState(() => (from as { position?: DriverLatestDto } | null)?.position ?? null);

  const [state, dispatch] = useReducer(mapViewReducer, undefined, () => ({
    ...initialMapView,
    // Survives a reload, which on a full-screen operational page matters.
    tab: params.get('tab') === 'drivers' ? ('drivers' as const) : ('tasks' as const),
    taskTab: TASK_TAB_VALUES.find((t) => t === params.get('list')) ?? 'unassigned',
    selectedDriverId: params.get('driver'),
    // Also how the consignments table opens the route it has just planned.
    selectedRouteId: params.get('route'),
    // A preference, not a location — so localStorage, not the URL.
    colourByDriver: localStorage.getItem(COLOUR_PREF_KEY) === '1',
    plotEnd: (localStorage.getItem(PLOT_END_PREF_KEY) === 'pickup'
      ? 'pickup'
      : 'delivery') as PlotEnd,
  }));

  useEffect(() => {
    const next = new URLSearchParams();
    if (state.tab !== 'tasks') next.set('tab', state.tab);
    if (state.taskTab !== 'unassigned') next.set('list', state.taskTab);
    if (state.selectedDriverId) next.set('driver', state.selectedDriverId);
    if (state.selectedRouteId) next.set('route', state.selectedRouteId);
    setParams(next, { replace: true });
  }, [state.tab, state.taskTab, state.selectedDriverId, state.selectedRouteId, setParams]);

  useEffect(() => {
    localStorage.setItem(COLOUR_PREF_KEY, state.colourByDriver ? '1' : '0');
  }, [state.colourByDriver]);

  useEffect(() => {
    localStorage.setItem(PLOT_END_PREF_KEY, state.plotEnd);
  }, [state.plotEnd]);

  const pinsQuery = useMapPins();
  const driversQuery = useMapDrivers();

  const rawPins = pinsQuery.data?.data;
  /**
   * Re-plotted at the chosen end ONCE, here, before anything reads a coordinate.
   * The map, the sidebar, the lasso and the widget anchor all derive from this
   * array, so they cannot disagree about where a task is.
   */
  const pins = useMemo(
    () => (rawPins ? plotAt(rawPins, state.plotEnd) : undefined),
    [rawPins, state.plotEnd],
  );
  const meta = pinsQuery.data?.meta;
  const drivers = driversQuery.data ?? [];

  const mode = colourMode(state);

  /** The roster is the single source for colour; the pin's own index is ignored. */
  const colorIndexOf = useCallback(
    (driverId: string) => drivers.find((d) => d.id === driverId)?.colorIndex,
    [drivers],
  );

  /** Likewise the roster's signed photo link, for the face on a driver pin. */
  const photoOf = useCallback(
    (driverId: string) => drivers.find((d) => d.id === driverId)?.photoUrl ?? null,
    [drivers],
  );

  /** Sidebar rows for the TASKS tab. */
  const taskPins = useMemo(() => visiblePins(pins, state), [pins, state]);

  /** See `mapPinsFor` — the DRIVERS tab always shows assigned work. */
  const mapPins = useMemo(() => mapPinsFor(pins, state), [pins, state]);

  const groups = useMemo(() => groupByCoord(plottable(mapPins)), [mapPins]);
  const lastSeen = state.tab === 'drivers' && clicked?.driverId === state.selectedDriverId ? clicked : null;
  const anchors = useMemo(
    () => [...(lastSeen ? [[lastSeen.lat, lastSeen.lng] as [number, number]] : []), ...boundsOf(mapPins)],
    [lastSeen, mapPins],
  );

  const tasksForDriver = useCallback(
    (driverId: string) =>
      (pins ?? []).filter((p) => p.driver?.id === driverId && isOpenStatus(p.status)),
    [pins],
  );

  const borderColourOf = useCallback(
    (pin: MapPinDto) => pinColour(pin, mode, colorIndexOf),
    [mode, colorIndexOf],
  );

  /* ---- the open widget ------------------------------------------- */

  const openPin = useMemo(
    () => (state.openTaskId ? (pins ?? []).find((p) => p.id === state.openTaskId) ?? null : null),
    [pins, state.openTaskId],
  );
  const openGroup = state.openTaskId ? groupOf(groups, state.openTaskId) : null;

  // Close it when its task leaves the filtered set — but never merely because a
  // refetch happened, which is why this checks membership rather than identity.
  useEffect(() => {
    if (state.openTaskId && !mapPins.some((p) => p.id === state.openTaskId)) {
      dispatch({ type: 'OPEN_TASK', taskId: null });
    }
  }, [mapPins, state.openTaskId]);

  const closeWidget = useCallback(() => dispatch({ type: 'OPEN_TASK', taskId: null }), []);
  const openTask = useCallback((taskId: string) => dispatch({ type: 'OPEN_TASK', taskId }), []);

  /**
   * A pin click: open its card, or ctrl-click to add it to the selection.
   *
   * Whole GROUPS toggle together. A marker showing "12" stands for twelve
   * orders, so taking half of them because the lead happened to be selected
   * already would be arbitrary — the group is decided by its lead, and every
   * pin in it follows.
   *
   * Stable identity matters here: TaskPin is memoised on primitives, and an
   * unstable callback would make every marker on screen re-render on each
   * selection change.
   */
  const onPinClick = useCallback((taskId: string, taskIds: string, additive: boolean) => {
    if (!additive) {
      dispatch({ type: 'OPEN_TASK', taskId });
      return;
    }
    for (const id of taskIds.split(',')) {
      dispatch({ type: 'TOGGLE_ONE', taskId: id });
    }
  }, []);

  /* ---- reused task modals ---------------------------------------- */

  const [viewId, setViewId] = useState<string | null>(null);
  const [cardId, setCardId] = useState<string | null>(null);
  const [statusId, setStatusId] = useState<string | null>(null);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [assignId, setAssignId] = useState<string | null>(null);
  const [bulkAssignOpen, setBulkAssignOpen] = useState(false);

  // Re-fetched in full: a map row carries no items or timeline, so a summary
  // would show an itemless order and then fail to save.
  const viewTask = useTask(viewId);
  const cardTask = useTask(cardId);
  const statusTask = useTask(statusId);
  const trackTask = useTask(trackId);
  // The window takes a list, one order or many. Same array until the order itself
  // changes, so a pins refetch behind it cannot look like a new selection.
  const statusTasks = useMemo(() => (statusTask ? [statusTask] : []), [statusTask]);
  const actions = useTaskActions();
  const { flash } = useToast();

  const doAssign = (driverId: string) => {
    if (assignId) actions.assign([assignId], driverId);
    setAssignId(null);
  };

  /* ---- lasso selection and bulk assign ---------------------------- */

  const selected = useMemo(() => selectedPins(pins, state), [pins, state]);
  const routeActions = useRouteActions();

  /**
   * Resolve a lassoed rectangle to task ids.
   *
   * Only pins actually on the map are considered — `mapPins`, not every task —
   * because a rectangle can only mean what the operator could see inside it. An
   * unmappable task is listed in the sidebar and has no position to be caught by.
   */
  const onLasso = useCallback(
    (b: { north: number; south: number; east: number; west: number }, additive: boolean) => {
      const caught = mapPins
        .filter(
          (p) =>
            p.lat !== null &&
            p.lng !== null &&
            p.lat <= b.north &&
            p.lat >= b.south &&
            p.lng <= b.east &&
            p.lng >= b.west,
        )
        .map((p) => p.id);
      dispatch({ type: 'SELECT_MANY', taskIds: caught, additive });
    },
    [mapPins],
  );

  const clearSelection = useCallback(() => dispatch({ type: 'CLEAR_SELECTION' }), []);

  /** Bulk assign reports per order, so a partial result is the normal outcome. */
  const doBulkAssign = (driverId: string) => {
    const ids = selected.map((p) => p.id);
    setBulkAssignOpen(false);
    routeActions.assignBulk.mutate(
      { ids, driverId },
      {
        onSuccess: (res) => {
          if (res.counts.failed === 0) {
            flash(`Assigned ${res.counts.assigned} orders`);
          } else {
            // Name what did not make it, and why. "3 of 50 failed" on its own is useless.
            flash(
              `Assigned ${res.counts.assigned} of ${res.counts.requested}. Skipped: ${nameSome(res.failed)}`,
            );
          }
          // Only the refused ones stay selected, so something can be done about them.
          dispatch({ type: 'SELECT_MANY', taskIds: res.failed.map((f) => f.id), additive: false });
        },
        onError: (err) => flash(`Could not assign: ${err.message}`),
      },
    );
  };

  /**
   * Bulk unassign acts on the ASSIGNED orders only: anything a driver has started
   * is refused by the server anyway, and offering it here would only inflate the
   * count the operator is asked to confirm.
   */
  const selectedAssigned = useMemo(
    () => selected.filter((p) => p.status === 'ASSIGNED'),
    [selected],
  );
  // A Cancelled order needs Reinstate & assign, which takes one order at a time.
  const assignable = selected.filter(
    (p) => canAssignDriver(p.status as TaskStatus) && !isClosedOff(p.status),
  ).length;
  const routable = selected.filter(
    (p) => isOpenStatus(p.status) && p.receiverLat !== null && p.receiverLng !== null,
  ).length;
  /** Every selected order already has a driver — the bar's labels follow this. */
  const allAssigned = selected.length > 0 && selected.every((p) => p.driver !== null);
  const [unassignOpen, setUnassignOpen] = useState(false);

  const doBulkUnassign = async () => {
    try {
      const res = await routeActions.unassignBulk.mutateAsync(selectedAssigned.map((p) => p.id));
      let summary = `${res.counts.unassigned} unassigned`;
      if (res.counts.failed > 0) {
        // Same rule as bulk assign: name the orders that did not make it, and why.
        summary += ` · ${res.counts.failed} skipped: ${nameSome(res.failed)}`;
      }
      flash(summary);
      clearSelection();
    } catch (err) {
      flash(`Could not unassign: ${(err as Error).message}`);
    } finally {
      setUnassignOpen(false);
    }
  };

  /* ---- Assign & route ------------------------------------------- */

  // The window sorts the orders, assigns them and saves the route in one request.
  const [showCreateRoute, setShowCreateRoute] = useState(false);

  /** Send is on the driver's panel, so that is where a saved plan leads. */
  const openPlannedRoute = (planned: RouteDto) => {
    setShowCreateRoute(false);
    dispatch({ type: 'SHOW_ROUTE', driverId: planned.driver.id, routeId: planned.id });
  };

  /* ---- the selected driver's routes ------------------------------- */

  const planDriverId = state.tab === 'drivers' ? state.selectedDriverId : null;
  const { routes } = useDriverRoutes(planDriverId);
  /** The one route on the map and in the panel; the driver's others only show as faded pins. */
  const route = activeRoute(state, routes);
  const routeId = route?.id ?? null;
  const dimmedTaskIds = useMemo(() => otherRouteStops(routes, route), [routes, route]);

  const [proposal, setProposal] = useState<RouteOptimiseDto | null>(null);

  useEffect(() => {
    // It belongs to one route; switching drivers or route tabs must not leave a
    // stale "saves 23 min" attached to another plan.
    setProposal(null);
  }, [planDriverId, routeId]);

  /*
   * Clearing on the switch is not enough: Optimise can take a minute, so its answer
   * may arrive when another route is open. And one made before the last change to
   * the route would only be refused.
   */
  const shownProposal =
    route && proposal?.routeId === route.id && proposal.version >= route.version ? proposal : null;

  /** Only the route it is for is held back, so the others stay usable during a long Optimise. */
  const routeBusy =
    (routeActions.reorder.isPending && routeActions.reorder.variables.routeId === routeId) ||
    (routeActions.optimise.isPending && routeActions.optimise.variables.routeId === routeId);

  /* ---- camera ---------------------------------------------------- */

  // Kept separate from the intent on purpose: the intent decides whether to
  // re-centre, this decides whether zoom may change. Only the button bumps it.
  const [fitToken, setFitToken] = useState(0);
  const intent = frameIntent(state);

  /* ---- live traffic overlay --------------------------------------- */

  // A preference, not a location — so localStorage, matching the colour switch.
  const [traffic, setTraffic] = useState(
    () => localStorage.getItem(TRAFFIC_PREF_KEY) === '1',
  );
  const [trafficToken, setTrafficToken] = useState(0);

  useEffect(() => {
    localStorage.setItem(TRAFFIC_PREF_KEY, traffic ? '1' : '0');
  }, [traffic]);

  useEffect(() => {
    // Leaflet caches tiles by URL, so a layer left on would keep showing whatever
    // traffic looked like when it was switched on. Bumping the token changes the
    // URL and forces a refetch.
    if (!traffic) return;
    const id = window.setInterval(() => setTrafficToken((n) => n + 1), TRAFFIC_REFRESH_MS);
    return () => window.clearInterval(id);
  }, [traffic]);

  /* ---- live driver positions --------------------------------------- */

  /*
   * Off by default and gated on the toggle, unlike the task feed.
   *
   * `useDriverPositions(enabled)` opens a realtime socket AND a 30s poll, so
   * leaving it running for an operator who never opens the layer is real cost
   * for nothing. The task pins are different — those are the point of the page.
   */
  const [showDrivers, setShowDrivers] = useState(
    () => localStorage.getItem(DRIVERS_PREF_KEY) === '1',
  );

  useEffect(() => {
    localStorage.setItem(DRIVERS_PREF_KEY, showDrivers ? '1' : '0');
  }, [showDrivers]);

  const positionsQuery = useDriverPositions(showDrivers);
  const positions = useMemo(() => {
    const live = showDrivers ? (positionsQuery.data ?? []) : [];
    return lastSeen && !live.some((d) => d.driverId === lastSeen.driverId) ? [...live, lastSeen] : live;
  }, [showDrivers, positionsQuery.data, lastSeen]);

  /*
   * Which driver's card is open. Held as an id rather than the position object,
   * so the card re-renders from each fresh fix instead of freezing on the one
   * that was current when it was clicked — a live pin whose card says something
   * older than the pin itself is worse than no card.
   */
  const [openDriverId, setOpenDriverId] = useState<string | null>(null);

  const openDriver = openDriverId
    ? (positions.find((d) => d.driverId === openDriverId) ?? null)
    : null;

  // Stable, or every marker's `icon` prop changes identity and Leaflet rebuilds
  // all of them — eating the very click being made.
  const selectDriver = useCallback(
    (driverId: string) => setOpenDriverId((cur) => (cur === driverId ? null : driverId)),
    [],
  );
  const closeDriver = useCallback(() => setOpenDriverId(null), []);

  // Turning the layer off must not leave an orphaned card floating over the map.
  useEffect(() => {
    if (!showDrivers) setOpenDriverId(null);
  }, [showDrivers]);

  /** The DRIVERS tab's own behaviour, reached from the map instead of the list. */
  const showDriverTasks = useCallback(
    (driverId: string) => {
      dispatch({ type: 'SELECT_TAB', tab: 'drivers' });
      // SELECT_DRIVER toggles, so re-dispatching for the driver already selected
      // would deselect them and show every task instead of theirs.
      dispatch({ type: 'CLEAR_DRIVER' });
      dispatch({ type: 'SELECT_DRIVER', driverId });
      setOpenDriverId(null);
    },
    [],
  );

  const counts: Record<TaskTab, number> = meta?.counts ?? {
    unassigned: 0,
    assigned: 0,
    completed: 0,
  };

  return (
    // Phones: map on top, the task/driver list underneath (a 320px sidebar
    // beside the map would leave a phone about 70px of map). dvh so the
    // browser's address bar does not push the list off the bottom.
    <div className="flex h-[calc(100dvh-58px)] min-h-0 flex-col md:flex-row">
      {/*
        `isolate` is load-bearing. Leaflet gives its panes z-index 200–700 but
        leaves the container `position: relative` with no z-index, so it creates
        no stacking context and those panes compete in the PAGE context — where
        they beat Radix's `z-50` dialog and the map paints over View/Edit.
        Isolating here contains Leaflet's z-indices without changing layout.
      */}
      <section className="relative isolate min-h-0 min-w-0 flex-1">
        <MapCanvas className="size-full">
          <FitBounds intent={intent} anchors={anchors} fitToken={fitToken} />
          <InvalidateOnResize />
          {traffic && <TrafficLayer refreshToken={trafficToken} />}
          {positions.length > 0 && (
            <DriverLayer
              positions={positions}
              colorIndexOf={colorIndexOf}
              photoOf={photoOf}
              onSelect={selectDriver}
              openDriverId={openDriverId}
            />
          )}
          {/* Disabled while a dialog is open, so a stray shift-drag behind it
              cannot silently rewrite the selection the dialog is acting on. */}
          <RectangleSelect
            onSelect={onLasso}
            enabled={
              !showCreateRoute &&
              !bulkAssignOpen &&
              !unassignOpen &&
              !assignId &&
              !cardId &&
              !viewId &&
              !statusId
            }
          />
          {route && (
            <RouteLayer
              route={route}
              activeConsignmentId={state.openTaskId}
              onSelectStop={openTask}
            />
          )}
          <PinLayer
            groups={groups}
            plotEnd={state.plotEnd}
            colourMode={mode}
            colorIndexOf={colorIndexOf}
            openTaskId={state.openTaskId}
            selectedTaskIds={state.selectedTaskIds}
            dimmedTaskIds={dimmedTaskIds}
            onSelect={onPinClick}
            openPin={openPin}
          />
          {openDriver && (
            <PinWidgetLayer lat={openDriver.lat} lng={openDriver.lng} onClose={closeDriver}>
              <DriverWidget
                position={openDriver}
                driver={drivers.find((d) => d.id === openDriver.driverId)}
                onClose={closeDriver}
                onShowTasks={showDriverTasks}
              />
            </PinWidgetLayer>
          )}
          {openPin && openPin.lat !== null && openPin.lng !== null && (
            <PinWidgetLayer lat={openPin.lat} lng={openPin.lng} onClose={closeWidget}>
              <TaskWidget
                pin={openPin}
                plotEnd={state.plotEnd}
                siblings={openGroup?.pins ?? [openPin]}
                onClose={closeWidget}
                onView={(id) => setViewId(id)}
                onEdit={(id) => setCardId(id)}
                onAssign={(id) => setAssignId(id)}
                driverPhotoUrl={
                  openPin.driver
                    ? (drivers.find((d) => d.id === openPin.driver?.id)?.photoUrl ?? null)
                    : null
                }
                onSelectSibling={openTask}
              />
            </PinWidgetLayer>
          )}
        </MapCanvas>

        {/* Above Leaflet's highest pane (popup, 700). Safe to be this high: the
            surrounding section is isolated, so it cannot outrank a dialog. */}
        {/* left-[52px]: clear of Leaflet's +/- zoom control, which sits at the
            map's top-left (10px margin + ~34px) and used to cover "All Days". */}
        <div className="pointer-events-none absolute top-3 left-[52px] z-[800] flex max-w-[calc(100%-9.5rem)] flex-col items-start gap-2 md:max-w-none">
          <MapFilterBar state={state} dispatch={dispatch} />

          {meta?.truncated && (
            // Loud on purpose: a dispatcher assigning work against a map that is
            // quietly missing tasks is worse than an error.
            <p className="pointer-events-auto rounded-lg border border-[var(--status-warning)] bg-card px-2.5 py-1.5 text-xs text-foreground">
              Showing {meta.returned} of {meta.total} — narrow by client or date.
            </p>
          )}

          {meta && meta.unmappable > 0 && (
            <p className="pointer-events-auto rounded-lg border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
              {meta.unmappable} task{meta.unmappable === 1 ? '' : 's'} without a location — listed,
              not mapped.
            </p>
          )}

          {pinsQuery.isError && (
            <p className="pointer-events-auto rounded-lg border border-destructive bg-card px-2.5 py-1.5 text-xs text-destructive">
              Could not load tasks.
            </p>
          )}
        </div>

        {/* One bottom overlay for the traffic legend and the selection bar. Below
            xl the centred bar reaches the right edge, so the legend stacks above
            it whatever height the bar wraps to; from xl there is room side by
            side, and the legend is lifted out to its own corner as before. */}
        <div className="pointer-events-none absolute inset-x-3 bottom-4 z-[800] flex flex-col items-center gap-2">
          {traffic && (
            // Only while the layer is on — a legend for a hidden layer is noise, and
            // the colours mean nothing without it. On phones the bar spans the
            // whole map, so the legend steps aside while a selection is open.
            <div
              className={`pointer-events-none self-end rounded-xl border bg-card/95 px-3 py-2 shadow-lg backdrop-blur xl:absolute xl:right-0 xl:bottom-0 ${
                selected.length > 0 ? 'max-sm:hidden' : ''
              }`}
            >
              <p className="mb-1.5 font-mono text-[10px] tracking-wider text-muted-foreground uppercase">
                Live traffic
              </p>
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                {[
                  ['#2ae57b', 'Free'],
                  ['#ffc105', 'Slow'],
                  ['#fb2d09', 'Heavy'],
                  ['#ad0000', 'Stopped'],
                ].map(([colour, label]) => (
                  <span key={label} className="flex items-center gap-1">
                    <span
                      aria-hidden
                      className="inline-block h-[3px] w-3.5 rounded-full"
                      style={{ background: colour }}
                    />
                    <span className="text-[10px] text-muted-foreground">{label}</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          <SelectionBar
            count={selected.length}
            assignable={assignable}
            routable={routable}
            unassignable={selectedAssigned.length}
            allAssigned={allAssigned}
            onAssign={() => setBulkAssignOpen(true)}
            onUnassign={() => setUnassignOpen(true)}
            onCreateRoute={() => setShowCreateRoute(true)}
            onClear={clearSelection}
            busy={routeActions.assignBulk.isPending || routeActions.unassignBulk.isPending}
          />
        </div>

        <div className="absolute top-3 right-3 z-[800] flex flex-col items-end gap-2">
          {/* Which end of every job the pins sit on. The letter on each segment is
              the letter the pins will carry, so the control doubles as the key. */}
          <div
            role="group"
            aria-label="Plot pins at"
            className="flex gap-0.5 rounded-lg border bg-card p-0.5 shadow-md"
          >
            {PLOT_ENDS.map((end) => {
              const active = state.plotEnd === end;
              return (
                <button
                  key={end}
                  type="button"
                  aria-pressed={active}
                  title={
                    end === 'pickup'
                      ? 'Plot every job at its pickup address'
                      : 'Plot every job at its drop-off address'
                  }
                  onClick={() => dispatch({ type: 'SET_PLOT_END', end })}
                  // Phones: a square letter-only segment. The word stays for screen
                  // readers; the letter is what the pins carry, so it still reads.
                  className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-2.5 pl-1.5 text-xs font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 max-sm:size-9 max-sm:justify-center max-sm:px-0 ${
                    active ? 'bg-primary text-on-accent' : 'text-foreground hover:bg-muted'
                  }`}
                >
                  <span
                    className={`grid size-4 place-items-center rounded-full text-[10px] leading-none font-bold max-sm:size-5 max-sm:text-xs ${
                      active ? 'bg-card text-primary' : 'bg-muted text-foreground'
                    }`}
                  >
                    {endGlyph(end)}
                  </span>
                  <span className="max-sm:sr-only">{end === 'pickup' ? 'Pickup' : 'Drop-off'}</span>
                </button>
              );
            })}
          </div>

          <IconButton
            title="Fit to tasks"
            aria-label="Fit to tasks"
            className="border-map-control-line bg-map-control"
            onClick={() => setFitToken((n) => n + 1)}
          >
            <Icon name="navigation" size={16} />
          </IconButton>

          <IconButton
            title={traffic ? 'Hide live traffic' : 'Show live traffic'}
            aria-label="Live traffic"
            aria-pressed={traffic}
            className={`bg-map-control ${traffic ? 'border-primary text-primary' : 'border-map-control-line'}`}
            onClick={() => setTraffic((v) => !v)}
          >
            <Icon name="truck" size={16} />
          </IconButton>

          <IconButton
            title={showDrivers ? 'Hide drivers' : 'Show live driver positions'}
            aria-label="Live driver positions"
            aria-pressed={showDrivers}
            className={`bg-map-control ${showDrivers ? 'border-primary text-primary' : 'border-map-control-line'}`}
            onClick={() => setShowDrivers((v) => !v)}
          >
            <Icon name="users" size={16} />
          </IconButton>
        </div>
      </section>

      <MapSidebar
        state={state}
        dispatch={dispatch}
        counts={counts}
        taskPins={taskPins}
        drivers={drivers}
        tasksForDriver={tasksForDriver}
        borderColourOf={borderColourOf}
        onOpenTask={openTask}
        onAssign={(id) => setAssignId(id)}
        onEdit={(id) => setCardId(id)}
        loading={pinsQuery.isPending}
        routePicked={route?.id === state.selectedRouteId}
        routePanel={
          route ? (
            <>
              <RouteTabs
                routes={routes}
                activeId={route.id}
                onSelect={(id) => dispatch({ type: 'SELECT_ROUTE', routeId: id })}
              />
              {/* Keyed: an open dialog or a half-dragged stop never carries over to the next route. */}
              <RoutePanel
                key={route.id}
                route={route}
                proposal={shownProposal}
                busy={routeBusy}
                onOpenTask={openTask}
                onReorder={(ids) =>
                  routeActions.reorder.mutateAsync({
                    routeId: route.id,
                    consignmentIds: ids,
                    version: route.version,
                  })
                }
                onOptimise={(meetDeadlines) =>
                  routeActions.optimise.mutateAsync(
                    { routeId: route.id, meetDeadlines },
                    { onSuccess: setProposal },
                  )
                }
                onApplyProposal={async () => {
                  if (!shownProposal) return;
                  await routeActions.reorder.mutateAsync(
                    {
                      routeId: shownProposal.routeId,
                      consignmentIds: shownProposal.consignmentIds,
                      version: shownProposal.version,
                      // Applying an optimised order is the one reorder that asks the
                      // server to re-measure the route, so its saved cost matches.
                      recalculate: true,
                      // What it was planned for becomes the route's own choice.
                      meetDeadlines: shownProposal.meetDeadlines,
                    },
                    { onSuccess: () => setProposal(null) },
                  );
                }}
                onDismissProposal={() => setProposal(null)}
              />
            </>
          ) : null
        }
      />

      <ViewTaskModal
        open={!!viewId}
        task={viewTask}
        onClose={() => setViewId(null)}
        onTrack={(id) => setTrackId(id)}
        onEdit={(id) => {
          setViewId(null);
          setCardId(id);
        }}
      />

      <TaskCardModal
        open={!!cardId}
        task={cardTask}
        onClose={() => setCardId(null)}
        // Returns the save's promise: the card closes itself through onClose once
        // the order is saved, and stays open when the server or a ticked quote refuses.
        onSave={(id, values, items, editReason) => actions.update(id, values, items, editReason)}
        onChangeStatus={(id) => {
          setCardId(null);
          setStatusId(id);
        }}
      />

      <ChangeStatusModal
        open={!!statusId}
        tasks={statusTasks}
        onClose={() => setStatusId(null)}
      />

      <DriverAssignPopover
        open={!!assignId}
        onClose={() => setAssignId(null)}
        taskCount={1}
        // Turns the picker into the ranked list plus the proximity map.
        consignmentId={assignId}
        onAssign={doAssign}
      />

      {/* Bulk assign reuses the same picker; without a single consignment it
          shows the plain roster rather than the drive-time ranking, because
          several orders have no one pickup to measure against. */}
      <DriverAssignPopover
        open={bulkAssignOpen}
        onClose={() => setBulkAssignOpen(false)}
        taskCount={selected.length}
        consignmentId={selected.length === 1 ? selected[0].id : null}
        onAssign={doBulkAssign}
        pending={routeActions.assignBulk.isPending}
      />

      <ConfirmDialog
        open={unassignOpen}
        title={`Unassign ${selectedAssigned.length} order${selectedAssigned.length === 1 ? '' : 's'}?`}
        body="Orders a driver has already started are skipped. Drivers are told the job was removed, and the orders leave their planned routes."
        confirmLabel="Unassign"
        busy={routeActions.unassignBulk.isPending}
        onConfirm={() => void doBulkUnassign()}
        onCancel={() => setUnassignOpen(false)}
      />

      <CreateRouteModal
        open={showCreateRoute}
        onClose={() => setShowCreateRoute(false)}
        orders={selected}
        onDone={openPlannedRoute}
      />

      <DriverLocationModal open={!!trackId} task={trackTask} onClose={() => setTrackId(null)} />
    </div>
  );
}
