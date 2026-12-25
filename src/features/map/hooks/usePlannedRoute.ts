import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api';
import type {
  CancelRouteInput,
  DriverRoutesDto,
  PlanFindings,
  PlanRouteInput,
  PlannedRouteDto,
  RouteDto,
  RouteOptimiseDto,
} from '@/lib/api';
import { assignMany, unassignMany } from '@/store/bulkOrders';
import { refreshOrders } from '@/store/refreshOrders';

/**
 * A driver's planned routes: Route 1, Route 2, Route 3, one list per driver.
 *
 * Nested under `['routes']` rather than `['consignments']`: a plan is not a
 * consignment, so a change to an order's details leaves it alone. Realtime
 * refetches the prefix when an order's status changes, which is free, because
 * reading a route never calls Google (the line is saved).
 *
 * Not polled. A plan changes when someone edits it, not on a timer.
 */
export const routeKey = (driverId: string | null) => ['routes', 'driver', driverId] as const;

/** What the last planning of a route found. Outside `['routes']`, so a refetch leaves it alone. */
export const routeResultKey = (routeId: string) => ['route-result', routeId] as const;

/** One array, so an empty list does not look like a new one on every render. */
const NO_ROUTES: RouteDto[] = [];

export function useDriverRoutes(driverId: string | null, enabled = true) {
  const query = useQuery({
    queryKey: routeKey(driverId),
    queryFn: () => api.routesForDriver(driverId as string),
    enabled: enabled && !!driverId,
    staleTime: 30_000,
  });

  return {
    routes: query.data?.routes ?? NO_ROUTES,
    /** What a new route will be called. Null until the list has arrived. */
    nextRouteNo: query.data?.nextRouteNo ?? null,
    isLoading: enabled && !!driverId && query.isPending,
    error: (query.error as Error | null) ?? null,
  };
}

type StoredFindings = PlanFindings & { version: number };

/**
 * The late and unplaced stops of a route, or null when they are not known.
 *
 * Only an answer that asked Google names them and nothing is stored on the
 * server, so they are kept here until the page is reloaded. They belong to one
 * version: after a hand reorder nobody knows the arrival times.
 */
export function useRouteFindings(route: RouteDto | null): PlanFindings | null {
  const { data } = useQuery<StoredFindings>({
    queryKey: routeResultKey(route?.id ?? ''),
    // Never fetched; `useRouteActions` writes it.
    queryFn: skipToken,
    gcTime: Infinity,
  });
  return route && data?.version === route.version ? data : null;
}

export function useRouteActions() {
  const qc = useQueryClient();

  /** Orders may have come off several drivers' routes, so every cached plan is read again. */
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['routes'] });
    void qc.invalidateQueries({ queryKey: ['consignments'] });
    void qc.invalidateQueries({ queryKey: ['drivers'] });
  };

  /**
   * Somebody else changed the route or its orders: without this, every next click is
   * refused too. Or no answer came, and the change may have been saved all the same.
   */
  const onError = (err: Error) => {
    if (!(err instanceof ApiError) || err.status === 409) refresh();
  };

  /**
   * Corrects a driver's cached list, if there is one: a single route is not a list,
   * the driver may have others. A read that is already on its way may have started
   * before the change and would put the old list back, so it is started again.
   */
  const writeRoutes = async (driverId: string, change: (routes: RouteDto[]) => RouteDto[]) => {
    const key = routeKey(driverId);
    const reading = qc.isFetching({ queryKey: key }) > 0;
    await qc.cancelQueries({ queryKey: key });
    qc.setQueryData<DriverRoutesDto>(key, (old) => old && { ...old, routes: change(old.routes) });
    if (reading) void qc.invalidateQueries({ queryKey: key });
  };

  /**
   * Written straight into the cache rather than invalidated: the answer IS the
   * whole new route. It is there before `mutateAsync` resolves, so a caller can
   * select it at once.
   */
  const putRoute = async (route: PlannedRouteDto) => {
    if (route.late || route.unplaced) {
      qc.setQueryData<StoredFindings>(routeResultKey(route.id), {
        version: route.version,
        late: route.late,
        unplaced: route.unplaced,
      });
    }
    await writeRoutes(route.driver.id, (routes) =>
      routes.some((r) => r.id === route.id)
        ? routes.map((r) => (r.id === route.id ? route : r))
        : [...routes, route],
    );
  };

  /** Assign and route in one step: a new route, or orders added to one. */
  const plan = useMutation({
    mutationFn: (input: PlanRouteInput) => api.planRoute(input),
    onSuccess: putRoute,
    // Also after a failure: when the answer was lost, the route may have been saved.
    onSettled: () => refreshOrders(qc),
  });

  const assignBulk = useMutation({
    mutationFn: ({ ids, driverId }: { ids: string[]; driverId: string }) => assignMany(ids, driverId),
    onSettled: refresh,
  });

  const unassignBulk = useMutation({
    mutationFn: unassignMany,
    onSettled: refresh,
  });

  /** A hand reorder sends the order alone; applying a suggestion adds both options. */
  const reorder = useMutation({
    mutationFn: ({
      routeId,
      consignmentIds,
      version,
      ...opts
    }: {
      routeId: string;
      consignmentIds: string[];
      version: number;
      recalculate?: true;
      meetDeadlines?: boolean;
    }) => api.reorderRoute(routeId, consignmentIds, version, opts),
    onSuccess: putRoute,
    onError,
  });

  /** Redraw the saved order on the road, with the traffic of now. Never moves a stop. */
  const recalculate = useMutation({
    mutationFn: ({ routeId, version }: { routeId: string; version: number }) =>
      api.recalculateRoute(routeId, version),
    onSuccess: putRoute,
    onError,
  });

  /** A suggestion only. Check its `routeId` before showing it: it can take a minute to arrive. */
  const optimise = useMutation<RouteOptimiseDto, Error, { routeId: string; meetDeadlines: boolean }>({
    mutationFn: ({ routeId, meetDeadlines }) => api.optimiseRoute(routeId, meetDeadlines),
    onError,
  });

  /** Closes one route; the driver's others keep their numbers. */
  const cancel = useMutation({
    mutationFn: ({ routeId, version, orders, reason }: CancelRouteInput & { routeId: string; driverId: string }) =>
      api.cancelRoute(routeId, { version, orders, reason }),
    onSuccess: (_res, { routeId, driverId }) =>
      writeRoutes(driverId, (routes) => routes.filter((r) => r.id !== routeId)),
    // It changes the orders too. After a failure as well, as with a plan.
    onSettled: () => refreshOrders(qc),
  });

  const send = useMutation({
    mutationFn: (routeId: string) => api.sendRoute(routeId),
    onSuccess: ({ route }) => putRoute(route),
    onError,
  });

  const removeStop = useMutation({
    mutationFn: ({
      routeId,
      consignmentId,
      version,
    }: {
      routeId: string;
      consignmentId: string;
      version: number;
    }) => api.removeRouteStop(routeId, consignmentId, version),
    // The map rows name the route an order is on, and this one has just left it.
    onSuccess: async (route) => {
      await putRoute(route);
      void qc.invalidateQueries({ queryKey: ['consignments'] });
      void qc.invalidateQueries({ queryKey: ['drivers'] });
    },
    onError,
  });

  return {
    plan,
    assignBulk,
    unassignBulk,
    reorder,
    recalculate,
    optimise,
    cancel,
    send,
    removeStop,
  };
}
