import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { ApiError, api } from '@/lib/api';
import type { DriverRoutesDto, PlannedRouteDto, RouteDto } from '@/lib/api';
import { routeKey, useDriverRoutes, useRouteActions, useRouteFindings } from './usePlannedRoute';

/*
 * A driver has several routes, cached as one list. Every write must correct its
 * own entry in that list and leave the others alone.
 */

const route = (id: string, routeNo: number, over: Partial<RouteDto> = {}): RouteDto => ({
  id,
  routeNo,
  routeDate: '2026-12-24',
  meetDeadlines: true,
  driver: { id: 'ali', name: 'Ali', code: null, mapColorIndex: 0 },
  status: 'ACTIVE',
  version: 1,
  start: { lat: 43.6, lng: -79.6, label: null },
  end: null,
  sequenceSource: 'OPTIMISED',
  optimisedAt: null,
  createdAt: '2026-12-24T12:00:00.000Z',
  stops: [],
  points: [],
  distanceM: 1,
  durationS: 1,
  geometryError: null,
  needsReview: false,
  trafficAware: true,
  ...over,
});

const LATE = [{ consignmentId: 'c1', orderNo: 'ABC-1', arrivesAt: '2026-12-24T17:20:00.000Z', dueAt: '2026-12-24T17:00:00.000Z' }];
const changed = () => new ApiError(409, 'ROUTE_CHANGED', 'Route changed, refresh');

let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={qc}>{children}</QueryClientProvider>
);
const list = () => qc.getQueryData<DriverRoutesDto>(routeKey('ali'));
const stale = (key: readonly unknown[]) => qc.getQueryState(key)?.isInvalidated;

/** The list as it is on screen, plus what else a planning action touches. */
function cached(routes = [route('r1', 1), route('r2', 2)]) {
  qc.setQueryData<DriverRoutesDto>(routeKey('ali'), { routes, nextRouteNo: 3 });
  qc.setQueryData<DriverRoutesDto>(routeKey('bilal'), { routes: [], nextRouteNo: 1 });
  qc.setQueryData(['consignments', 'map', {}], { data: [] });
  qc.setQueryData(['drivers', 'map'], []);
}

const actions = () => renderHook(() => useRouteActions(), { wrapper }).result;

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } });
});
afterEach(() => vi.restoreAllMocks());

describe('useDriverRoutes', () => {
  it('reads every route of the driver and the number the next one gets', async () => {
    const get = vi
      .spyOn(api, 'routesForDriver')
      .mockResolvedValue({ routes: [route('r1', 1), route('r3', 3)], nextRouteNo: 4 });
    const { result } = renderHook(() => useDriverRoutes('ali'), { wrapper });

    expect(result.current.isLoading).toBe(true);
    await waitFor(() => expect(result.current.routes.map((r) => r.id)).toEqual(['r1', 'r3']));
    expect(result.current.nextRouteNo).toBe(4);
    expect(get).toHaveBeenCalledWith('ali');
  });

  it('asks for nothing without a driver, and keeps one empty list', () => {
    const get = vi.spyOn(api, 'routesForDriver');
    const { result, rerender } = renderHook(() => useDriverRoutes(null), { wrapper });
    const first = result.current.routes;
    rerender();

    expect(get).not.toHaveBeenCalled();
    expect(result.current).toEqual({ routes: [], nextRouteNo: null, isLoading: false, error: null });
    // A new array each render would re-run everything the map derives from it.
    expect(result.current.routes).toBe(first);
  });
});

describe('useRouteActions: the cached list', () => {
  it('replaces only the route that was reordered', async () => {
    cached();
    vi.spyOn(api, 'reorderRoute').mockResolvedValue(route('r2', 2, { version: 2 }));
    const result = actions();

    await act(() => result.current.reorder.mutateAsync({ routeId: 'r2', consignmentIds: ['a', 'b'], version: 1 }));

    expect(list()?.routes.map((r) => [r.id, r.version])).toEqual([['r1', 1], ['r2', 2]]);
    expect(list()?.nextRouteNo).toBe(3);
  });

  it('sends the choice with an applied suggestion and leaves it out of a hand reorder', async () => {
    cached();
    const send = vi.spyOn(api, 'reorderRoute').mockResolvedValue(route('r1', 1, { version: 2 }));
    const result = actions();

    await act(() => result.current.reorder.mutateAsync({ routeId: 'r1', consignmentIds: ['a'], version: 1 }));
    expect(send).toHaveBeenLastCalledWith('r1', ['a'], 1, {});

    await act(() =>
      result.current.reorder.mutateAsync({
        routeId: 'r1',
        consignmentIds: ['a'],
        version: 1,
        recalculate: true,
        meetDeadlines: false,
      }),
    );
    expect(send).toHaveBeenLastCalledWith('r1', ['a'], 1, { recalculate: true, meetDeadlines: false });
  });

  it('has a planned route in the list before the caller goes on, then reads everything again', async () => {
    cached();
    vi.spyOn(api, 'planRoute').mockResolvedValue(route('r3', 3));
    const result = actions();

    let seen: string[] | undefined;
    await act(async () => {
      await result.current.plan.mutateAsync({
        driverId: 'ali',
        consignmentIds: ['a', 'b'],
        moveIds: ['b'],
        meetDeadlines: true,
        clientKey: 'k',
      });
      seen = list()?.routes.map((r) => r.id);
    });

    expect(seen).toEqual(['r1', 'r2', 'r3']);
    // Orders may have come from Bilal, so his routes are read again too.
    expect(stale(routeKey('bilal'))).toBe(true);
    expect(stale(['consignments', 'map', {}])).toBe(true);
    expect(stale(['drivers', 'map'])).toBe(true);
  });

  it('does not make up a list when none was read: the driver may have other routes', async () => {
    vi.spyOn(api, 'planRoute').mockResolvedValue(route('r3', 3));
    const result = actions();
    await act(() =>
      result.current.plan.mutateAsync({
        driverId: 'ali',
        consignmentIds: ['a', 'b'],
        moveIds: [],
        meetDeadlines: true,
        clientKey: 'k',
      }),
    );
    expect(list()).toBeUndefined();
  });

  it('is not overwritten by a read that started before the change', async () => {
    cached();
    let answerOldRead = (_: DriverRoutesDto) => {};
    let answerNewRead = (_: DriverRoutesDto) => {};
    const read = vi
      .spyOn(api, 'routesForDriver')
      .mockReturnValueOnce(new Promise((r) => (answerOldRead = r)))
      .mockReturnValueOnce(new Promise((r) => (answerNewRead = r)));
    vi.spyOn(api, 'reorderRoute').mockResolvedValue(route('r1', 1, { version: 2 }));
    const { result } = renderHook(() => ({ read: useDriverRoutes('ali'), act: useRouteActions() }), { wrapper });

    act(() => void qc.invalidateQueries({ queryKey: routeKey('ali') }));
    await act(() => result.current.act.reorder.mutateAsync({ routeId: 'r1', consignmentIds: ['a'], version: 1 }));
    await act(async () => answerOldRead({ routes: [route('r1', 1)], nextRouteNo: 2 }));
    expect(list()?.routes.map((r) => [r.id, r.version])).toEqual([['r1', 2], ['r2', 1]]);

    // Started again, because the stopped read may have carried news of another route.
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => answerNewRead({ routes: [route('r1', 1, { version: 2 }), route('r2', 2, { version: 7 })], nextRouteNo: 3 }));
    await waitFor(() => expect(list()?.routes[1]?.version).toBe(7));
  });

  it('does not miss a planned route because the very first read was still on its way', async () => {
    let answerOldRead = (_: DriverRoutesDto) => {};
    vi.spyOn(api, 'routesForDriver')
      .mockReturnValueOnce(new Promise((r) => (answerOldRead = r)))
      .mockResolvedValue({ routes: [route('r1', 1), route('r2', 2)], nextRouteNo: 3 });
    vi.spyOn(api, 'planRoute').mockResolvedValue(route('r2', 2));
    const { result } = renderHook(() => ({ read: useDriverRoutes('ali'), act: useRouteActions() }), { wrapper });

    await act(() =>
      result.current.act.plan.mutateAsync({
        driverId: 'ali',
        consignmentIds: ['a', 'b'],
        moveIds: [],
        meetDeadlines: true,
        clientKey: 'k',
      }),
    );
    await act(async () => answerOldRead({ routes: [route('r1', 1)], nextRouteNo: 2 }));

    await waitFor(() => expect(result.current.read.routes.map((r) => r.id)).toEqual(['r1', 'r2']));
  });

  it('takes only the cancelled route out of the list', async () => {
    cached();
    const cancel = vi
      .spyOn(api, 'cancelRoute')
      .mockResolvedValue({ routeId: 'r2', routeNo: 2, unassigned: 21, cancelled: 0, kept: 4 });
    const result = actions();

    await act(() =>
      result.current.cancel.mutateAsync({ routeId: 'r2', driverId: 'ali', version: 1, orders: 'unassign' }),
    );

    // The body is strict on the server: no driver id in it.
    expect(cancel).toHaveBeenCalledWith('r2', { version: 1, orders: 'unassign' });
    expect(list()?.routes.map((r) => r.id)).toEqual(['r1']);
    expect(stale(['consignments', 'map', {}])).toBe(true);
  });

  it('puts the answer of Send and Remove into the same entry', async () => {
    cached();
    vi.spyOn(api, 'sendRoute').mockResolvedValue({
      route: route('r1', 1, { sent: { at: '2026-12-24T13:00:00.000Z', version: 1 } }),
    });
    vi.spyOn(api, 'removeRouteStop').mockResolvedValue(route('r2', 2, { version: 5 }));
    const result = actions();

    await act(() => result.current.send.mutateAsync('r1'));
    await act(() => result.current.removeStop.mutateAsync({ routeId: 'r2', consignmentId: 'a', version: 4 }));

    expect(list()?.routes.map((r) => [r.id, r.version, !!r.sent])).toEqual([
      ['r1', 1, true],
      ['r2', 5, false],
    ]);
  });
});

describe('useRouteActions: a refusal', () => {
  it('reads routes, pins and drivers again after any 409, so the next click has the right version', async () => {
    const attempts: Array<[string, (a: ReturnType<typeof useRouteActions>) => Promise<unknown>]> = [
      ['reorderRoute', (a) => a.reorder.mutateAsync({ routeId: 'r1', consignmentIds: [], version: 1 })],
      ['recalculateRoute', (a) => a.recalculate.mutateAsync({ routeId: 'r1', version: 1 })],
      ['optimiseRoute', (a) => a.optimise.mutateAsync({ routeId: 'r1', meetDeadlines: true })],
      ['sendRoute', (a) => a.send.mutateAsync('r1')],
      ['removeRouteStop', (a) => a.removeStop.mutateAsync({ routeId: 'r1', consignmentId: 'a', version: 1 })],
      ['cancelRoute', (a) => a.cancel.mutateAsync({ routeId: 'r1', driverId: 'ali', version: 1, orders: 'unassign' })],
      [
        'planRoute',
        (a) =>
          a.plan.mutateAsync({ driverId: 'ali', consignmentIds: [], moveIds: [], meetDeadlines: true, clientKey: 'k' }),
      ],
    ];
    for (const [method, run] of attempts) {
      cached();
      vi.spyOn(api as unknown as Record<string, () => Promise<unknown>>, method).mockRejectedValue(changed());
      const result = actions();
      await act(() => expect(run(result.current)).rejects.toThrow('Route changed, refresh'));

      expect([method, stale(routeKey('ali')), stale(['consignments', 'map', {}]), stale(['drivers', 'map'])]).toEqual([
        method,
        true,
        true,
        true,
      ]);
      // The list itself stays until the new one arrives.
      expect(list()?.routes).toHaveLength(2);
    }
  });

  it('reads nothing again when Google was down: nothing changed', async () => {
    cached();
    vi.spyOn(api, 'recalculateRoute').mockRejectedValue(new ApiError(503, 'SERVICE_UNAVAILABLE', 'Google is down'));
    const result = actions();
    await act(() => expect(result.current.recalculate.mutateAsync({ routeId: 'r1', version: 1 })).rejects.toThrow());
    expect(stale(routeKey('ali'))).toBe(false);
  });

  it.each([
    ['reorderRoute', (a) => a.reorder.mutateAsync({ routeId: 'r1', consignmentIds: [], version: 1 })],
    ['recalculateRoute', (a) => a.recalculate.mutateAsync({ routeId: 'r1', version: 1 })],
    ['sendRoute', (a) => a.send.mutateAsync('r1')],
    ['removeRouteStop', (a) => a.removeStop.mutateAsync({ routeId: 'r1', consignmentId: 'a', version: 1 })],
  ] as Array<[string, (a: ReturnType<typeof useRouteActions>) => Promise<unknown>]>)(
    'reads again when the answer of %s was lost, because it may have been saved',
    async (method, run) => {
      cached();
      vi.spyOn(api as unknown as Record<string, () => Promise<unknown>>, method).mockRejectedValue(
        new TypeError('Failed to fetch'),
      );
      const result = actions();
      await act(() => expect(run(result.current)).rejects.toThrow('Failed to fetch'));
      expect(stale(routeKey('ali'))).toBe(true);
    },
  );

  it('reads again when the answer of a plan was lost, because it may have been saved', async () => {
    cached();
    vi.spyOn(api, 'planRoute').mockRejectedValue(new TypeError('Failed to fetch'));
    const result = actions();
    await act(() =>
      expect(
        result.current.plan.mutateAsync({
          driverId: 'ali',
          consignmentIds: ['a', 'b'],
          moveIds: [],
          meetDeadlines: true,
          clientKey: 'k',
        }),
      ).rejects.toThrow('Failed to fetch'),
    );
    expect(stale(routeKey('ali'))).toBe(true);
  });
});

describe('useRouteActions: more orders than one request takes', () => {
  const ids = Array.from({ length: 501 }, (_, i) => `c${i}`);
  const refused = { id: 'c500', orderNo: 'DRZ-500', clientReference: 'PO-1', code: 'X', message: 'no' };

  it('assigns them in requests of 500 and answers as one', async () => {
    cached();
    const send = vi.spyOn(api, 'assignBulk').mockImplementation(async (part, driverId) => {
      const failed = part.includes('c500') ? [refused] : [];
      const assigned = part.filter((id) => id !== 'c500');
      return { driverId, assigned, failed, counts: { requested: part.length, assigned: assigned.length, failed: failed.length } };
    });
    const result = actions();
    const res = await act(() => result.current.assignBulk.mutateAsync({ ids, driverId: 'ali' }));
    expect(send.mock.calls.map(([part]) => part.length)).toEqual([500, 1]);
    expect(res.failed).toEqual([refused]);
    expect(res.counts).toEqual({ requested: 501, assigned: 500, failed: 1 });
    expect(stale(['consignments', 'map', {}])).toBe(true);
  });

  it('unassigns them the same way, and reads the map again when a later request fails', async () => {
    cached();
    vi.spyOn(api, 'unassignBulk').mockImplementation(async (part) => {
      if (part[0] !== 'c0') throw new TypeError('Failed to fetch');
      return { unassigned: part, failed: [], counts: { requested: 500, unassigned: 500, failed: 0 } };
    });
    const result = actions();
    await act(() =>
      expect(result.current.unassignBulk.mutateAsync(ids)).rejects.toThrow('only the first 500 of 501 orders were sent'),
    );
    expect(stale(['consignments', 'map', {}])).toBe(true);
    expect(stale(routeKey('ali'))).toBe(true);
  });
});

describe('useRouteFindings', () => {
  const recalculated = (over: Partial<PlannedRouteDto> = {}): PlannedRouteDto => ({
    ...route('r1', 1, { version: 2 }),
    late: LATE,
    unplaced: [],
    ...over,
  });

  function show(shown: RouteDto | null) {
    return renderHook(
      ({ r }: { r: RouteDto | null }) => ({ found: useRouteFindings(r), act: useRouteActions() }),
      { wrapper, initialProps: { r: shown } },
    );
  }

  it('keeps the late stops through a refetch of the routes', async () => {
    cached([route('r1', 1, { version: 2 })]);
    vi.spyOn(api, 'recalculateRoute').mockResolvedValue(recalculated());
    const { result } = show(route('r1', 1, { version: 2 }));
    expect(result.current.found).toBeNull();

    await act(() => result.current.act.recalculate.mutateAsync({ routeId: 'r1', version: 2 }));
    await waitFor(() => expect(result.current.found?.late).toEqual(LATE));

    // A driver's tap refetches ['routes']; the plain read knows nothing about late stops.
    await act(() => qc.invalidateQueries({ queryKey: ['routes'] }));
    expect(result.current.found?.late).toEqual(LATE);
  });

  it('forgets them once the route has changed, and shows them on no other route', async () => {
    cached();
    vi.spyOn(api, 'recalculateRoute').mockResolvedValue(recalculated());
    const { result, rerender } = show(route('r1', 1, { version: 2 }));
    await act(() => result.current.act.recalculate.mutateAsync({ routeId: 'r1', version: 2 }));
    await waitFor(() => expect(result.current.found).not.toBeNull());

    rerender({ r: route('r1', 1, { version: 3 }) });
    expect(result.current.found).toBeNull();
    rerender({ r: route('r2', 2, { version: 2 }) });
    expect(result.current.found).toBeNull();
    rerender({ r: null });
    expect(result.current.found).toBeNull();
  });

  it('keeps what is known when an answer did not ask Google', async () => {
    cached();
    vi.spyOn(api, 'recalculateRoute').mockResolvedValue(recalculated());
    // The same plan request again: the server returns the saved route, without findings.
    vi.spyOn(api, 'planRoute').mockResolvedValue(route('r1', 1, { version: 2 }));
    const { result } = show(route('r1', 1, { version: 2 }));
    await act(() => result.current.act.recalculate.mutateAsync({ routeId: 'r1', version: 2 }));
    await act(() =>
      result.current.act.plan.mutateAsync({
        driverId: 'ali',
        consignmentIds: ['a', 'b'],
        moveIds: [],
        meetDeadlines: true,
        clientKey: 'k',
      }),
    );
    await waitFor(() => expect(result.current.found?.late).toEqual(LATE));
  });
});

describe('the requests', () => {
  const calls = () =>
    vi.mocked(fetch).mock.calls.map(([url, init]) => [
      init?.method ?? 'GET',
      String(url).replace(/^https?:\/\/[^/]+/, ''),
      init?.body ? JSON.parse(init.body as string) : null,
    ]);

  it('are the ones the server expects', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response('{}', { status: 200 }));
    const plan = {
      driverId: 'ali',
      consignmentIds: ['a'],
      routeId: 'r1',
      version: 3,
      moveIds: [],
      meetDeadlines: true,
      clientKey: 'k',
    };

    await api.planRoute(plan);
    await api.routesForDriver('ali');
    await api.reorderRoute('r1', ['b', 'a'], 3);
    await api.reorderRoute('r1', ['b', 'a'], 3, { recalculate: true, meetDeadlines: false });
    await api.recalculateRoute('r1', 3);
    await api.optimiseRoute('r1', false);
    await api.cancelRoute('r1', { version: 3, orders: 'cancel', reason: 'Client called it off' });
    await api.routeLabelsPdf('r1');

    expect(calls()).toEqual([
      ['POST', '/api/routes/plan', plan],
      ['GET', '/api/routes/driver/ali', null],
      ['PATCH', '/api/routes/r1/sequence', { consignmentIds: ['b', 'a'], version: 3 }],
      ['PATCH', '/api/routes/r1/sequence', { consignmentIds: ['b', 'a'], version: 3, recalculate: true, meetDeadlines: false }],
      ['POST', '/api/routes/r1/recalculate', { version: 3 }],
      ['POST', '/api/routes/r1/optimise', { meetDeadlines: false }],
      ['DELETE', '/api/routes/r1', { version: 3, orders: 'cancel', reason: 'Client called it off' }],
      ['GET', '/api/consignments/labels.pdf?routeId=r1', null],
    ]);
    // Without it Express reads no body, and Cancel would be refused.
    const cancel = vi.mocked(fetch).mock.calls[6]?.[1];
    expect(new Headers(cancel?.headers).get('Content-Type')).toBe('application/json');
  });
});
