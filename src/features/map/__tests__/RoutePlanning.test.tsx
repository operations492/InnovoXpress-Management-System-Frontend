import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/queryClient';
import type { RouteDto } from '@/lib/api';
import { MapPage } from '../MapPage';
import type { RoutableOrder } from '../state/routePlan';

/*
 * Selecting on the map, and a driver's planned routes.
 *
 * Leaflet is mocked wholesale, so the shift-drag itself cannot be exercised here —
 * it is pixel geometry, which jsdom has none of. What IS asserted is everything
 * downstream of it: the bar that appears, the routes the DRIVERS tab loads, the
 * numbers on each stop, reordering, which route is on the map, and where a freshly
 * planned one opens. The Assign & route window is stood in for, as it has its own
 * tests; one test here goes through the real one, from the box to the open route.
 */

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="map">{children}</div>
  ),
  TileLayer: () => null,
  /** Only the task pins set an opacity; the route's own markers never fade. */
  Marker: ({ position, opacity }: { position: [number, number]; opacity?: number }) =>
    opacity === undefined ? null : (
      <div data-testid="task-pin" data-at={position.join(',')} data-opacity={opacity} />
    ),
  Tooltip: () => null,
  Polyline: (p: { positions: [number, number][] }) => (
    <div data-testid="route-line" data-points={p.positions.length} />
  ),
  useMap: () => ({
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    fitBounds: vi.fn(),
    panTo: vi.fn(),
    setView: vi.fn(),
    invalidateSize: vi.fn(),
    dragging: { enable: vi.fn(), disable: vi.fn() },
    boxZoom: { enable: vi.fn(), disable: vi.fn() },
    containerPointToLatLng: () => ({ lat: 31.5, lng: 74.35 }),
    getContainer: () => document.createElement('div'),
    getSize: () => ({ x: 800, y: 600 }),
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }),
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: () => ({}),
    latLngBounds: () => ({ getCenter: () => ({ lat: 31.5204, lng: 74.3587 }) }),
  },
}));

vi.mock('@/components/map/RectangleSelect', () => ({
  /** Pressing it drags a box over the whole map. */
  RectangleSelect: ({
    enabled,
    onSelect,
  }: {
    enabled?: boolean;
    onSelect: (box: object, additive: boolean) => void;
  }) => (
    <button
      data-testid="lasso"
      disabled={!enabled}
      onClick={() => onSelect({ north: 90, south: -90, east: 180, west: -180 }, false)}
    />
  ),
}));

const { realWindow } = vi.hoisted(() => ({ realWindow: { on: false } }));

vi.mock('../CreateRouteModal', async (original) => {
  const { CreateRouteModal: RealWindow } = await original<typeof import('../CreateRouteModal')>();
  /** Says which orders it was given, and reports ROUTE_2 as the route the server saved. */
  const StandIn = ({
    open,
    orders,
    onClose,
    onDone,
  }: {
    open: boolean;
    orders: RoutableOrder[];
    onClose: () => void;
    onDone: (route: RouteDto) => void;
  }) =>
    open ? (
      <div role="dialog" aria-label="Assign & route">
        <span>{orders.map((o) => o.orderNo).join(', ')}</span>
        <button onClick={() => onDone(ROUTE_2 as unknown as RouteDto)}>Save route</button>
        <button onClick={onClose}>Close window</button>
      </div>
    ) : null;
  type Props = Parameters<typeof RealWindow>[0];
  return {
    CreateRouteModal: (props: Props) => (realWindow.on ? <RealWindow {...props} /> : <StandIn {...props} />),
  };
});

const ME = {
  id: 'u1',
  email: 'admin@test.local',
  name: 'Test Admin',
  role: 'admin',
  active: true,
  driver: null,
};

const DRIVERS = [
  { id: 'd1', name: 'Bilal Ahmed', code: 'DRV-2', active: true, onShift: true, colorIndex: 2, assignedCount: 2 },
  { id: 'd2', name: 'Ali Raza', code: 'DRV-3', active: true, onShift: true, colorIndex: 3, assignedCount: 0 },
];

const pin = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  orderNo: 'DRZ-1',
  status: 'ASSIGNED',
  taskType: 'DELIVERY',
  priority: 'NORMAL',
  lat: 31.47,
  lng: 74.41,
  senderLat: 31.52,
  senderLng: 74.35,
  receiverLat: 31.47,
  receiverLng: 74.41,
  clientName: 'Daraz',
  senderName: 'Daraz Hub',
  senderLine1: '1 Warehouse Way',
  senderProvince: 'ON',
  senderCity: 'Mississauga',
  receiverName: 'Sana Yousaf',
  receiverLine1: '88 Christie Street',
  receiverProvince: 'ON',
  receiverCity: 'Lahore',
  totalQty: 3,
  pickupAfter: null,
  deliverBefore: null,
  driver: { id: 'd1', name: 'Bilal Ahmed', colorIndex: 2 },
  ...over,
});

/** A pin at its own spot, so a test can tell the markers apart. */
const at = (lat: number) => ({ lat, receiverLat: lat });

/**
 * One unassigned order so the TASKS tab (which opens first) has something to show,
 * two assigned ones that make up the driver's Route 1, one on Route 2 and one loose job.
 */
const PINS = [
  pin({ id: 'p0', orderNo: 'DRZ-0', status: 'UNASSIGNED', driver: null, receiverLine1: '12 Depot Road' }),
  pin(),
  pin({ id: 'p2', orderNo: 'DRZ-2', receiverLine1: '55 Reserve Road', ...at(31.48) }),
  pin({ id: 'p3', orderNo: 'DRZ-3', receiverLine1: '9 Kennedy Road', ...at(31.49) }),
  pin({ id: 'p4', orderNo: 'DRZ-4', receiverLine1: '3 Loose Lane', ...at(31.5) }),
];

const stop = (seq: number, id: string, line1: string, issues: string[] = []) => ({
  seq,
  consignmentId: id,
  orderNo: `DRZ-${seq}`,
  status: 'ASSIGNED',
  priority: 'NORMAL',
  receiverName: 'Someone',
  receiverLine1: line1,
  receiverProvince: 'ON',
  receiverCity: 'Lahore',
  pickupAfter: null,
  deliverBefore: null,
  lat: 31.47,
  lng: 74.41,
  issues,
});

const ROUTE = {
  id: 'r1',
  routeNo: 1,
  routeDate: null,
  meetDeadlines: true,
  driver: { id: 'd1', name: 'Bilal Ahmed', code: 'DRV-2', mapColorIndex: 2 },
  status: 'ACTIVE',
  version: 3,
  start: { lat: 31.4183, lng: 74.1725, label: 'Sundar Depot' },
  end: null,
  sequenceSource: 'OPTIMISED',
  optimisedAt: '2026-08-18T09:00:00.000Z',
  createdAt: '2026-08-18T09:00:00.000Z',
  stops: [stop(1, 'p1', '88 Christie Street'), stop(2, 'p2', '55 Reserve Road')],
  points: [
    [31.4183, 74.1725],
    [31.47, 74.41],
  ],
  distanceM: 24670,
  durationS: 2400,
  geometryError: null,
  needsReview: false,
  trafficAware: false,
};

/** Another run of the same driver, with its own line. */
const ROUTE_2 = {
  ...ROUTE,
  id: 'r2',
  routeNo: 2,
  version: 1,
  stops: [stop(1, 'p3', '9 Kennedy Road')],
  points: [
    [31.4183, 74.1725],
    [31.45, 74.2],
    [31.48, 74.3],
    [31.49, 74.41],
  ],
};

const listOf = (...routes: object[]) => json({ routes, nextRouteNo: routes.length + 1 });

/** Optimise suggests the two stops of Route 1 the other way round. */
const PROPOSAL = {
  routeId: 'r1',
  consignmentIds: ['p2', 'p1'],
  version: 3,
  unchanged: false,
  meetDeadlines: true,
  current: { distanceM: 24670, durationS: 2400 },
  proposed: { distanceM: 20000, durationS: 1800 },
  saves: { distanceM: 4670, durationS: 600 },
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );

/** Overridden per test. */
let routeReply: () => Promise<Response>;
let optimiseReply: () => Promise<Response>;
let planReply: (body: unknown) => Promise<Response>;
let sendReply: () => Promise<Response>;
/** Null: the server saves the order it is given. */
let sequenceReply: (() => Promise<Response>) | null;
let pins: ReturnType<typeof pin>[];
const patched: unknown[] = [];
/** What Optimise was asked: the address and the body. */
const optimised: [string, unknown][] = [];

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  window.history.replaceState({}, '', '/map');
  patched.length = 0;
  optimised.length = 0;
  routeReply = () => listOf(ROUTE);
  optimiseReply = () => json(PROPOSAL);
  planReply = () => json(ROUTE_2, 201);
  sequenceReply = null;
  pins = PINS;
  realWindow.on = false;

  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );

  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) return json({ user: ME });
      if (url.includes('/api/map/drivers')) return json({ data: DRIVERS });
      if (url.includes('/api/map/pins')) {
        return json({
          data: pins,
          meta: {
            counts: { unassigned: 1, assigned: 4, completed: 0 },
            byStatus: { UNASSIGNED: 1, ASSIGNED: 4 },
            byDriver: { d1: 4 },
            unmappable: 0,
            total: 5,
            returned: 5,
            truncated: false,
          },
        });
      }
      if (url.includes('/api/routes/driver/d2')) return listOf();
      if (url.includes('/api/routes/driver/')) return routeReply();
      if (url.endsWith('/api/routes/r1/send')) return sendReply();
      if (url.endsWith('/api/routes/plan')) return planReply(JSON.parse(String(init?.body)));
      if (url.includes('/sequence')) {
        patched.push(JSON.parse(String(init?.body)));
        if (sequenceReply) return sequenceReply();
        const order = JSON.parse(String(init?.body)).consignmentIds as string[];
        return json({
          ...ROUTE,
          version: ROUTE.version + 1,
          sequenceSource: 'MANUAL',
          stops: order.map((id, i) =>
            stop(i + 1, id, id === 'p1' ? '88 Christie Street' : '55 Reserve Road'),
          ),
          // A different order really does produce a different line — the real
          // server recomputes it. Three points instead of two, so a test can see it.
          points: [
            [31.4183, 74.1725],
            [31.5, 74.3],
            [31.47, 74.41],
          ],
          distanceM: 36900,
          durationS: 3126,
        });
      }
      if (url.includes('/optimise')) {
        optimised.push([new URL(url, 'http://x').pathname, JSON.parse(String(init?.body))]);
        return optimiseReply();
      }
      return json({ data: [], meta: {} });
    }),
  );
});

const renderMap = () =>
  render(
    <AppProviders>
      <MapPage />
    </AppProviders>,
  );

/** How many points the drawn line has: 2 for Route 1, 4 for Route 2. */
const lineLength = () => Number(screen.getAllByTestId('route-line')[0].dataset.points);

const isFaded = (lat: number) => {
  const marker = screen.getAllByTestId('task-pin').find((m) => m.dataset.at === `${lat},74.41`);
  return Number(marker!.dataset.opacity) < 1;
};

/** Open DRIVERS and expand the one driver, which is what loads their plan. */
async function openDriver() {
  renderMap();
  await userEvent.click(await screen.findByRole('button', { name: /drivers/i }));
  await userEvent.click(await screen.findByRole('button', { name: /Bilal Ahmed/i }));
}

const openRoute = async (name: RegExp) =>
  userEvent.click(await screen.findByRole('tab', { name }));

describe('selection', () => {
  it('shows no selection bar until something is caught', async () => {
    renderMap();
    await screen.findByText('12 Depot Road');
    expect(screen.queryByText(/selected$/i)).not.toBeInTheDocument();
  });

  it('hands the caught orders to the Assign & route window, one being enough', async () => {
    renderMap();
    await screen.findByText('12 Depot Road');

    await userEvent.click(screen.getByTestId('lasso'));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    // One order can be added to a route the driver already has.
    await userEvent.click(screen.getByRole('button', { name: 'Assign & route' }));

    const win = screen.getByRole('dialog', { name: 'Assign & route' });
    expect(within(win).getByText('DRZ-0')).toBeInTheDocument();
    // A drag behind the window must not change the orders being planned.
    expect(screen.getByTestId('lasso')).toBeDisabled();

    await userEvent.click(within(win).getByRole('button', { name: 'Close window' }));
    expect(screen.queryByRole('dialog', { name: 'Assign & route' })).not.toBeInTheDocument();
    // Nothing was planned, so the selection is still there to work with.
    expect(screen.getByText('1 selected')).toBeInTheDocument();
  });

  it('opens the driver on the new route once it is planned', async () => {
    routeReply = () => listOf(ROUTE, ROUTE_2);
    renderMap();
    await screen.findByText('12 Depot Road');
    await userEvent.click(screen.getByTestId('lasso'));
    await userEvent.click(screen.getByRole('button', { name: 'Assign & route' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save route' }));

    // Route 2, not Route 1, which a driver opens on by default.
    expect(await screen.findByText(/planned route · 1 stop/i)).toBeInTheDocument();
    await waitFor(() => expect(lineLength()).toBe(4));
    expect(screen.queryByRole('dialog', { name: 'Assign & route' })).not.toBeInTheDocument();
    expect(screen.queryByText(/selected$/i)).not.toBeInTheDocument();
    expect(window.location.search).toBe('?tab=drivers&driver=d1&route=r2');
  });

  it('shows the route itself, not the top of the driver’s job list above it', async () => {
    const shown: Element[] = [];
    // Not in jsdom, which has no layout.
    Element.prototype.scrollIntoView = function (this: Element) {
      shown.push(this);
    };
    try {
      routeReply = () => listOf(ROUTE, ROUTE_2);
      await openDriver();
      await screen.findByText(/planned route · 2 stops/i);
      // Opened by hand, the driver's jobs come first.
      expect(shown).toEqual([]);

      await openRoute(/route 2/i);
      await screen.findByText(/planned route · 1 stop/i);
      expect(shown).toHaveLength(1);
      expect(shown[0]).toContainElement(screen.getByRole('tab', { name: /route 2/i }));

      // Cancelled since, and then a colleague plans another one: nobody here asked for that.
      const readAgain = () => act(() => queryClient.invalidateQueries({ queryKey: ['routes'] }));
      routeReply = () => listOf();
      await readAgain();
      await waitFor(() => expect(screen.queryByText(/planned route/i)).not.toBeInTheDocument());
      routeReply = () => listOf({ ...ROUTE_2, id: 'r3', routeNo: 3 });
      await readAgain();
      await screen.findByRole('tab', { name: /route 3/i });
      expect(shown).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
  });

  it('plans through the real window, and the new route opens with its late stop named', async () => {
    realWindow.on = true;
    const due = '2026-08-18T16:00:00.000Z';
    pins = [...PINS, pin({ id: 'p5', orderNo: 'DRZ-5', status: 'UNASSIGNED', driver: null, ...at(31.51) })];
    const planned = {
      ...ROUTE_2,
      sent: null,
      stops: [stop(1, 'p5', '88 Christie Street'), { ...stop(2, 'p0', '12 Depot Road'), deliverBefore: due }],
    };
    const bodies: unknown[] = [];
    planReply = (body) => {
      bodies.push(body);
      routeReply = () => listOf(ROUTE, planned);
      // Only this answer names late stops: the list read right after it does not.
      const late = [{ consignmentId: 'p0', orderNo: 'DRZ-0', arrivesAt: '2026-08-18T16:20:00.000Z', dueAt: due }];
      return json({ ...planned, late, unplaced: [] }, 201);
    };

    renderMap();
    await screen.findByText('12 Depot Road');
    await userEvent.click(screen.getByTestId('lasso'));
    await userEvent.click(screen.getByRole('button', { name: 'Assign & route' }));

    const win = await screen.findByRole('dialog', { name: 'Assign & route' });
    await userEvent.click(await within(win).findByRole('button', { name: /Bilal Ahmed/ }));
    // He has Route 1 already, and it stays as it is.
    expect(await within(win).findByRole('radio', { name: 'New route (Route 2)' })).toBeChecked();
    await userEvent.click(within(win).getByRole('button', { name: 'Assign & route' }));

    expect(await screen.findByText(/planned route · 2 stops/i)).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe('?tab=drivers&driver=d1&route=r2'));
    expect(bodies).toEqual([
      {
        driverId: 'd1',
        consignmentIds: ['p0', 'p5'],
        moveIds: [],
        start: { lat: 31.52, lng: 74.35, label: '1 Warehouse Way, Mississauga' },
        meetDeadlines: true,
        clientKey: expect.any(String),
      },
    ]);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.getByTestId('route-findings')).toHaveTextContent('1 stop will arrive late: DRZ-0 (');
    expect(screen.getByTestId('route-sent-state')).toHaveTextContent("Not sent: Bilal Ahmed can't see this route yet");
    expect(screen.getByRole('button', { name: 'Send to driver' })).toBeEnabled();
  });
});

describe('a driver with several routes', () => {
  beforeEach(() => {
    routeReply = () => listOf(ROUTE, ROUTE_2);
  });

  it('draws one route at a time and fades the pins of the others', async () => {
    await openDriver();
    await screen.findByText(/planned route · 2 stops/i);

    expect(lineLength()).toBe(2);
    expect([31.47, 31.48].map(isFaded)).toEqual([false, false]);
    expect(isFaded(31.49)).toBe(true);
    // A job on no route is still work to be seen.
    expect(isFaded(31.5)).toBe(false);

    await openRoute(/route 2/i);

    expect(await screen.findByText(/planned route · 1 stop/i)).toBeInTheDocument();
    expect(lineLength()).toBe(4);
    expect([31.47, 31.48].map(isFaded)).toEqual([true, true]);
    expect([31.49, 31.5].map(isFaded)).toEqual([false, false]);
  });

  it('opens on the route the address names, and keeps the address up to date', async () => {
    window.history.replaceState({}, '', '/map?tab=drivers&driver=d1&route=r2');
    renderMap();

    expect(await screen.findByText(/planned route · 1 stop/i)).toBeInTheDocument();
    expect(window.location.search).toBe('?tab=drivers&driver=d1&route=r2');

    await openRoute(/route 1/i);
    expect(await screen.findByText(/planned route · 2 stops/i)).toBeInTheDocument();
    expect(window.location.search).toBe('?tab=drivers&driver=d1&route=r1');
  });

  it('drops a suggestion when another route is opened', async () => {
    await openDriver();
    await screen.findByText(/planned route · 2 stops/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await screen.findByTestId('route-proposal');

    await openRoute(/route 2/i);
    expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument();

    await openRoute(/route 1/i);
    expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument();
  });

  it('never shows a suggestion or a refusal on a route it is not for', async () => {
    let answer!: (r: Response) => void;
    optimiseReply = () => new Promise<Response>((resolve) => (answer = resolve));
    await openDriver();
    await screen.findByText(/planned route · 2 stops/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await waitFor(() => expect(optimised).toHaveLength(1));

    // Planning can take a minute, and the other routes stay usable meanwhile.
    await openRoute(/route 2/i);
    expect(screen.getByRole('button', { name: /re-optimise/i })).toBeEnabled();

    answer(await json(PROPOSAL));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument();
    expect(patched).toHaveLength(0);

    // The same for an answer that says no.
    await openRoute(/route 1/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await waitFor(() => expect(optimised).toHaveLength(2));
    await openRoute(/route 2/i);
    answer(await json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Google is down' } }, 503));
    await waitFor(() => expect(queryClient.isMutating()).toBe(0));
    // Said in passing, with the route it is about, and not in the panel of Route 2.
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Route 1 for Bilal Ahmed was not optimised: Google is down',
    );
    expect(screen.queryByText('Google is down')).not.toBeInTheDocument();
  });

  it.each([
    ['the next driver', () => screen.getByRole('button', { name: /Ali Raza/i })],
    ['the Tasks tab', () => screen.getAllByRole('button', { name: /^tasks/i })[0]!],
  ])('says that a route was not sent when the operator went on to %s', async (_where, next) => {
    let answer!: (r: Response) => void;
    sendReply = () => new Promise<Response>((resolve) => (answer = resolve));
    await openDriver();
    await userEvent.click(await screen.findByRole('button', { name: 'Send to driver' }));
    await screen.findByText('Sending…');

    await userEvent.click(next());
    await waitFor(() => expect(screen.queryByText(/planned route/i)).not.toBeInTheDocument());
    answer(await json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Try again in a minute' } }, 503));
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Route 1 for Bilal Ahmed was not sent: Try again in a minute',
    );
  });
});

describe('a driver’s planned route', () => {
  it('loads when the driver is expanded, not before', async () => {
    renderMap();
    await screen.findByText('12 Depot Road');

    // The TASKS tab must not fetch anyone's plan.
    expect(
      (fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
        .map((c) => String(c[0]))
        .some((u) => u.includes('/api/routes/driver/')),
    ).toBe(false);

    await userEvent.click(await screen.findByRole('button', { name: /drivers/i }));
    await userEvent.click(await screen.findByRole('button', { name: /Bilal Ahmed/i }));

    expect(await screen.findByText(/planned route/i)).toBeInTheDocument();
  });

  it('numbers the stops and shows the totals', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);

    // 24670 m / 2400 s → 24.7 km · 40 min.
    expect(screen.getByText(/24\.7 km/)).toBeInTheDocument();
    expect(screen.getByText(/40 min/)).toBeInTheDocument();

    const list = screen.getByRole('list');
    const items = within(list).getAllByRole('listitem');
    expect(within(items[0]).getByText('1')).toBeInTheDocument();
    expect(within(items[1]).getByText('2')).toBeInTheDocument();
  });

  it('draws the line on the map', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);
    // Casing plus stroke — two polylines for one route.
    expect(await screen.findAllByTestId('route-line')).toHaveLength(2);
  });

  it('sends the operator’s order and the version it was looking at', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);

    await userEvent.click(screen.getByRole('button', { name: /move DRZ-2 up/i }));

    await waitFor(() => expect(patched).toHaveLength(1));
    // The version is what stops two dispatchers silently overwriting each other.
    expect(patched[0]).toEqual({ consignmentIds: ['p2', 'p1'], version: 3 });
  });

  it('goes back to the saved order, and says why, when the operator’s order is not saved', async () => {
    sequenceReply = () => Promise.reject(new TypeError('Failed to fetch'));
    let reads = 0;
    routeReply = () => {
      reads += 1;
      return listOf(ROUTE);
    };
    await openDriver();
    await screen.findByText(/planned route/i);
    const readBefore = reads;
    await userEvent.click(screen.getByRole('button', { name: /move DRZ-2 up/i }));

    expect(await screen.findByText('Failed to fetch')).toBeInTheDocument();
    const rows = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(rows.map((r) => /DRZ-\d/.exec(r.textContent ?? '')?.[0])).toEqual(['DRZ-1', 'DRZ-2']);
    // The answer was lost, so the order may have been saved all the same.
    await waitFor(() => expect(reads).toBeGreaterThan(readBefore));
  });

  it('says why a suggestion could not be applied', async () => {
    sequenceReply = () => json({ error: { code: 'ROUTE_CHANGED', message: 'Route changed, refresh' } }, 409);
    await openDriver();
    await screen.findByText(/planned route/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await userEvent.click(await screen.findByRole('button', { name: /apply/i }));
    expect(await screen.findByText('Route changed, refresh')).toBeInTheDocument();
  });

  it('reports what re-optimising would save, without applying it', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);

    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));

    // Scoped to the proposal box on purpose: the route's own total is 24.7 km,
    // which contains "4.7 km" as a substring and matches a page-wide query.
    const box = await screen.findByTestId('route-proposal');
    // 600s saved -> 10 min, 4670 m saved -> 4.7 km.
    expect(within(box).getByText(/10 min/)).toBeInTheDocument();
    expect(within(box).getByText(/4\.7 km/)).toBeInTheDocument();
    // Nothing applied: the operator decides.
    expect(patched).toHaveLength(0);
    expect(screen.getByRole('button', { name: /apply/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /keep mine/i })).toBeInTheDocument();
  });

  it('applies the proposal only when asked', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);

    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await userEvent.click(await screen.findByRole('button', { name: /apply/i }));

    await waitFor(() => expect(patched).toHaveLength(1));
    // With the choice it was planned for, which the route then keeps.
    expect(patched[0]).toEqual({
      consignmentIds: ['p2', 'p1'],
      version: 3,
      recalculate: true,
      meetDeadlines: true,
    });
    await waitFor(() => expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument());
  });

  it('asks for a suggestion with the route’s own choice', async () => {
    routeReply = () => listOf({ ...ROUTE, meetDeadlines: false });
    await openDriver();
    await screen.findByText(/planned route/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await waitFor(() =>
      expect(optimised).toEqual([['/api/routes/r1/optimise', { meetDeadlines: false }]]),
    );
  });

  it('takes the suggestion away once the route has moved on', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await screen.findByTestId('route-proposal');

    // Version 4 now; the suggestion was made for version 3 and would only be refused.
    await userEvent.click(screen.getByRole('button', { name: /move DRZ-2 up/i }));
    await waitFor(() => expect(patched).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('route-proposal')).not.toBeInTheDocument());
  });

  it('says why Optimise failed, until it is tried again', async () => {
    optimiseReply = () =>
      json({ error: { code: 'SERVICE_UNAVAILABLE', message: 'Google is down' } }, 503);
    await openDriver();
    await screen.findByText(/planned route/i);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    expect(await screen.findByText(/google is down/i)).toBeInTheDocument();

    optimiseReply = () => json(PROPOSAL);
    await userEvent.click(screen.getByRole('button', { name: /re-optimise/i }));
    await screen.findByTestId('route-proposal');
    expect(screen.queryByText(/google is down/i)).not.toBeInTheDocument();
  });

  it('flags a stop that changed under the plan rather than rewriting it', async () => {
    routeReply = () =>
      listOf({
        ...ROUTE,
        needsReview: true,
        stops: [
          stop(1, 'p1', '88 Christie Street', ['address-moved']),
          stop(2, 'p2', '55 Reserve Road'),
        ],
      });

    await openDriver();

    expect(await screen.findByText(/address changed since planning/i)).toBeInTheDocument();
    expect(screen.getByText(/some stops changed since this was planned/i)).toBeInTheDocument();
    // Still two stops — the route did not silently drop it.
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('says so when the line could not be drawn, and still lists the stops', async () => {
    routeReply = () =>
      listOf({
        ...ROUTE,
        points: [],
        geometryError: 'Routing engine unavailable — the order is shown without its line',
      });

    await openDriver();

    expect(await screen.findByText(/routing engine unavailable/i)).toBeInTheDocument();
    // A plan is still readable and reorderable without its geometry.
    expect(within(screen.getByRole('list')).getAllByRole('listitem')).toHaveLength(2);
  });

  it('shows nothing for a driver with no plan', async () => {
    routeReply = () => listOf();
    await openDriver();
    expect(screen.queryByText(/planned route/i)).not.toBeInTheDocument();
  });
});

describe('the drawn path follows the saved order', () => {
  it('redraws the line when stops are reordered', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);

    // Two overlaid polylines (casing + stroke), both on the original 2-point line.
    expect((await screen.findAllByTestId('route-line'))[0]).toHaveAttribute('data-points', '2');

    await userEvent.click(screen.getByRole('button', { name: /move DRZ-2 up/i }));

    // The whole point of the feature: your order, your path.
    await waitFor(() =>
      expect(screen.getAllByTestId('route-line')[0]).toHaveAttribute('data-points', '3'),
    );
  });

  it('shows the honest cost of the operator’s order, even when it is worse', async () => {
    await openDriver();
    await screen.findByText(/planned route/i);
    expect(screen.getByText(/24\.7 km/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /move DRZ-2 up/i }));

    // 36900 m / 3126 s -> 36.9 km, 52 min. Slower than the optimiser's order, and
    // said so rather than quietly showing the old number.
    await waitFor(() => expect(screen.getByText(/36\.9 km/)).toBeInTheDocument());
  });
});
