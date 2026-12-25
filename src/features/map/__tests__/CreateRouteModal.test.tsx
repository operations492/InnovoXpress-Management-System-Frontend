import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { ApiError, api } from '@/lib/api';
import type {
  DriverRoutesDto,
  MapDriverDto,
  PlanRouteInput,
  PlannedRouteDto,
  RouteDto,
  RouteStopDto,
} from '@/lib/api';
import type { AddressFieldProps, AddressValue } from '@/features/tasks/components/AddressAutocomplete';
import { CreateRouteModal } from '../CreateRouteModal';
import { routeKey } from '../hooks/usePlannedRoute';
import type { RoutableOrder } from '../state/routePlan';

/*
 * The one Assign & route window. How a selection is sorted is tested in
 * routePlan.test.ts; here it is what the operator sees, what is sent, and what
 * happens when the answer is a refusal or never comes.
 */

const BRAMPTON: AddressValue = { line1: '9 Main St', province: 'ON', city: 'Brampton', postcode: '', lat: 43.9, lng: -79.9 };
/** The real field opens a map and asks TomTom. */
vi.mock('@/features/tasks/components/AddressAutocomplete', () => ({
  AddressField: ({ label, optional, value, onSave }: AddressFieldProps) => (
    <button type="button" data-required={!optional} onClick={() => onSave(BRAMPTON)}>{`${label}: ${value.line1 || 'not set'}`}</button>
  ),
}));

const ALI = { id: 'ali', name: 'Ali' };
const BILAL = { id: 'bilal', name: 'Bilal' };
const CARL = { id: 'carl', name: 'Carl' };

const driver = (d: { id: string; name: string }, over: Partial<MapDriverDto> = {}): MapDriverDto => ({
  ...d,
  code: null,
  active: true,
  onShift: true,
  colorIndex: 0,
  assignedCount: 0,
  photoUrl: null,
  ...over,
});

const order = (id: string, over: Partial<RoutableOrder> = {}): RoutableOrder => ({
  id,
  orderNo: `DRZ-${id}`,
  status: over.driver ? 'ASSIGNED' : 'UNASSIGNED',
  driver: null,
  senderLat: 43.6,
  senderLng: -79.6,
  senderLine1: '6660 Kennedy Rd',
  senderCity: 'Mississauga',
  receiverLat: 43.7,
  receiverLng: -79.4,
  ...over,
});

const route = (routeNo: number, over: Partial<PlannedRouteDto> = {}): PlannedRouteDto => ({
  id: `r${routeNo}`,
  routeNo,
  routeDate: null,
  meetDeadlines: true,
  driver: { ...ALI, code: null, mapColorIndex: 0 },
  status: 'ACTIVE',
  version: 4,
  start: { lat: 43.6, lng: -79.6, label: '6660 Kennedy Rd' },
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
const stops = (...statuses: string[]) => statuses.map((status, i) => ({ consignmentId: `s${i}`, status }) as RouteStopDto);

let plan: MockInstance<typeof api.planRoute>;
const sent = (call = 0): PlanRouteInput => plan.mock.calls[call]![0];

function serve({ routes = [], nextRouteNo = routes.length + 1 }: { routes?: RouteDto[]; nextRouteNo?: number } = {}) {
  vi.spyOn(api, 'routesForDriver').mockResolvedValue({ routes, nextRouteNo });
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'mapDrivers').mockResolvedValue({
    data: [driver(ALI), driver(BILAL), driver(CARL, { onShift: false })],
  } as never);
  serve();
  plan = vi.spyOn(api, 'planRoute').mockResolvedValue(route(1));
});

function open(orders: RoutableOrder[], cached?: RouteDto[]) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  if (cached) qc.setQueryData<DriverRoutesDto>(routeKey('ali'), { routes: cached, nextRouteNo: 2 });
  const ui = (list: RoutableOrder[]) => (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <CreateRouteModal open orders={list} onClose={onClose} onDone={onDone} />
      </ToastProvider>
    </QueryClientProvider>
  );
  const { rerender, unmount } = render(ui(orders));
  return { onClose, onDone, unmount, refetched: (list: RoutableOrder[]) => rerender(ui(list)) };
}

const click = (name: string | RegExp, role = 'button') => screen.findByRole(role, { name }).then((el) => userEvent.click(el));
const pick = (name: string) => click(new RegExp(name));
const press = (name = 'Assign & route') => click(name);
const main = (name = 'Assign & route') => screen.getByRole('button', { name });
/** Ali's routes are read once he is picked, and the button waits for them. */
const ready = (name?: string) => waitFor(() => expect(main(name)).toBeEnabled());

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('Assign & route: a new route', () => {
  it('sends the orders, the start and the choice, and hands over the saved route', async () => {
    const { onDone } = open([order('a'), order('b')]);
    expect(main()).toBeDisabled();
    await pick('Ali');
    await ready();
    await press();

    await waitFor(() => expect(onDone).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'r1' })));
    expect(sent()).toEqual({
      driverId: 'ali',
      consignmentIds: ['a', 'b'],
      moveIds: [],
      start: { lat: 43.6, lng: -79.6, label: '6660 Kennedy Rd, Mississauga' },
      meetDeadlines: true,
      clientKey: expect.stringMatching(UUID),
    });
  });

  it('sends the end and the fastest route when they are chosen', async () => {
    open([order('a'), order('b')]);
    await pick('Ali');
    await click(/^End/);
    await click(/^Fastest route/, 'radio');
    await ready();
    await press();

    expect(sent()).toMatchObject({
      meetDeadlines: false,
      end: { lat: 43.9, lng: -79.9, label: '9 Main St, Brampton, ON' },
    });
  });

  it('needs a start, and works without an end', async () => {
    open([order('a'), order('b')]);
    expect(await screen.findByRole('button', { name: /^Start/ })).toHaveAttribute('data-required', 'true');
    expect(screen.getByRole('button', { name: /^End/ })).toHaveAttribute('data-required', 'false');
  });

  it('is what a driver with routes gets by default, under the server’s next number', async () => {
    // Route 2 was cancelled: its number is not used again.
    serve({ routes: [route(1)], nextRouteNo: 3 });
    open([order('a'), order('b')]);
    await pick('Ali');

    expect(await screen.findByRole('radio', { name: 'New route (Route 3)' })).toBeChecked();
    expect(screen.getByRole('radio', { name: /^Add to Route 1/ })).not.toBeChecked();
  });

  it('needs two orders and says so', async () => {
    open([order('a')]);
    await pick('Ali');

    expect(await screen.findByText('A new route needs at least 2 orders.')).toBeInTheDocument();
    expect(main()).toBeDisabled();
  });

  it('offers only drivers who are on shift', async () => {
    open([order('a'), order('b')]);
    expect(await screen.findByRole('button', { name: /Ali/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Carl/ })).not.toBeInTheDocument();
  });

  it('starts on the one driver who has every order that can still go', async () => {
    open([
      order('a', { driver: ALI }),
      order('b', { driver: ALI, status: 'PICKED_UP' }),
      // Finished orders keep their driver, and say nothing about who drives this route.
      order('c', { driver: BILAL, status: 'CANCELLED' }),
      order('d', { driver: BILAL, status: 'DELIVERED' }),
    ]);

    expect(await screen.findByText('2 already with Ali')).toBeInTheDocument();
    await ready();
  });

  it('starts at the pickup of the orders still to be collected', async () => {
    const collected = { driver: ALI, status: 'PICKED_UP', senderLat: 43.1, senderLine1: '1 Old Depot' };
    open([order('a', collected), order('b', collected), order('c', { driver: ALI })]);

    expect(await screen.findByText('3 already with Ali')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Start.*6660 Kennedy Rd$/ })).toBeInTheDocument();
    // What is on the van needs no pickup, so nothing is collected somewhere else.
    expect(screen.queryByText(/collected somewhere else/)).not.toBeInTheDocument();
  });

  it('warns about orders collected away from the start', async () => {
    open([order('a'), order('b'), order('c', { senderLat: 43.8 })]);
    expect(await screen.findByText(/^1 order is collected somewhere else/)).toBeInTheDocument();
  });

  it('counts the stops, and two orders at one address as one', async () => {
    open([order('a'), order('b'), order('c', { receiverLat: 43.8 })]);
    await pick('Ali');
    expect(await screen.findByText('3 orders · 2 stops · 1 shared address')).toBeInTheDocument();
  });

  it('counts the orders of every driver until one is picked', async () => {
    open([order('a', { driver: ALI }), order('b', { driver: BILAL }), order('c', { driver: BILAL, receiverLat: 43.8 })]);
    expect(await screen.findByText('3 orders · 2 stops · 1 shared address')).toBeInTheDocument();
    await pick('Ali');
    expect(await screen.findByText('1 order · 1 stop')).toBeInTheDocument();
  });

  it('names the late stops when it is done', async () => {
    plan.mockResolvedValue(
      route(2, {
        late: [{ consignmentId: 'a', orderNo: 'DRZ-a', arrivesAt: '2026-12-24T17:20:00.000Z', dueAt: '2026-12-24T17:00:00.000Z' }],
        unplaced: [{ consignmentId: 'b', orderNo: 'DRZ-b' }],
      }),
    );
    open([order('a'), order('b')]);
    await pick('Ali');
    await ready();
    await press();

    expect(
      await screen.findByText(
        'Route 2 saved for Ali. 1 stop will arrive late: DRZ-a (12:20 PM, due 12:00 PM). ' +
          'Google could not place 1 stop, so it is last: DRZ-b',
      ),
    ).toBeInTheDocument();
  });
});

describe('Assign & route: what the selection becomes', () => {
  const MIXED = [
    order('a'),
    order('b', { driver: ALI }),
    order('c', { driver: BILAL }),
    order('d', { driver: CARL }),
    order('e', { driver: BILAL }),
    order('f', { driver: ALI, route: { id: 'r1', routeNo: 1, routeDate: null } }),
    order('g', { driver: BILAL, status: 'PICKED_UP' }),
    order('h', { driver: ALI, status: 'DELIVERED' }),
    order('i', { receiverLat: null, receiverLng: null }),
  ];

  it('counts every group and lists what cannot be included, with the reason', async () => {
    serve({ routes: [route(1)] });
    open(MIXED);
    await pick('Ali');

    expect(await screen.findByText('1 unassigned, will be assigned to Ali')).toBeInTheDocument();
    expect(screen.getByText('1 already with Ali')).toBeInTheDocument();
    expect(screen.getByText('Move 1 from Route 1')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Move 2 from Bilal and 1 from Carl to Ali' })).not.toBeChecked();
    const out = screen.getByRole('list', { name: '3 cannot be included' });
    expect(within(out).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'DRZ-g: Already picked up by Bilal',
      'DRZ-h: Already delivered',
      'DRZ-i: No delivery pin',
    ]);
  });

  it('names an order that cannot be included by its External ID', async () => {
    open([order('a'), order('b'), order('c', { clientReference: 'PO-1001', status: 'DELIVERED' })]);
    const out = await screen.findByRole('list', { name: '1 cannot be included' });
    expect(within(out).getByRole('listitem')).toHaveTextContent('PO-1001: Already delivered');
  });

  it('takes nothing from another driver until that is ticked', async () => {
    open(MIXED);
    await pick('Ali');
    await ready();
    await press();
    expect(sent()).toMatchObject({ consignmentIds: ['a', 'b', 'f'], moveIds: ['f'] });
  });

  it('moves them after one tick, and names them in the request', async () => {
    open(MIXED);
    await pick('Ali');
    await click(/^Move 2 from Bilal/, 'checkbox');
    await press();
    expect(sent()).toMatchObject({
      consignmentIds: ['a', 'b', 'c', 'd', 'e', 'f'],
      moveIds: ['c', 'd', 'e', 'f'],
    });
  });

  it('asks again when an order joins the ones that were ticked, not when one drops out', async () => {
    const withBilal = (id: string) => order(id, { driver: BILAL });
    const { refetched } = open([order('a'), order('b'), withBilal('c'), withBilal('d')]);
    await pick('Ali');
    expect(await screen.findByText('Left out until you tick this.')).toBeInTheDocument();
    await click('Move 2 from Bilal to Ali', 'checkbox');
    expect(screen.queryByText('Left out until you tick this.')).not.toBeInTheDocument();

    refetched([order('a'), order('b'), order('c'), withBilal('d')]);
    expect(screen.getByRole('checkbox', { name: 'Move 1 from Bilal to Ali' })).toBeChecked();

    refetched([order('a'), withBilal('b'), order('c'), withBilal('d')]);
    expect(screen.getByRole('checkbox', { name: 'Move 2 from Bilal to Ali' })).not.toBeChecked();
  });

  it('asks again for another driver', async () => {
    vi.mocked(api.mapDrivers).mockResolvedValue({ data: [driver(ALI), driver(BILAL), driver(CARL)] } as never);
    open([order('a'), order('b'), order('c', { driver: BILAL })]);
    await pick('Ali');
    await click('Move 1 from Bilal to Ali', 'checkbox');
    await pick('Carl');
    expect(await screen.findByRole('checkbox', { name: 'Move 1 from Bilal to Carl' })).not.toBeChecked();
  });
});

describe('Assign & route: adding to a route', () => {
  const onRoute1 = { driver: ALI, route: { id: 'r1', routeNo: 1, routeDate: null } };

  it('sends the route and its version, without a start, for one order', async () => {
    serve({ routes: [route(1, { meetDeadlines: false, stops: stops('ASSIGNED', 'ASSIGNED') }), route(2)] });
    open([order('a'), order('b', onRoute1)]);
    await pick('Ali');
    await click(/^Add to Route 1/, 'radio');

    expect(screen.getByText('1 already on Route 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Start/ })).not.toBeInTheDocument();
    // The route's own choice.
    expect(screen.getByRole('radio', { name: /^Fastest route/ })).toBeChecked();
    await press('Add to Route 1');

    expect(sent()).toEqual({
      driverId: 'ali',
      routeId: 'r1',
      version: 4,
      consignmentIds: ['a'],
      moveIds: [],
      meetDeadlines: false,
      clientKey: expect.stringMatching(UUID),
    });
  });

  it('offers only unfinished routes, and goes back to a new one for another driver', async () => {
    serve({ routes: [route(1), route(2, { status: 'COMPLETED' })] });
    open([order('a'), order('b')]);
    await pick('Ali');
    await click(/^Add to Route 1/, 'radio');
    expect(screen.queryByRole('radio', { name: /^Add to Route 2/ })).not.toBeInTheDocument();

    await pick('Bilal');
    expect(await screen.findByRole('radio', { name: /^New route/ })).toBeChecked();
    expect(main()).toBeInTheDocument();
  });

  it('warns that the driver must go back once they have left the pickup (case 9)', async () => {
    serve({ routes: [route(1, { stops: stops('DELIVERED', 'EN_ROUTE_TO_DELIVERY') })] });
    open([order('a'), order('b'), order('c')]);
    await pick('Ali');
    expect(screen.queryByText(/must go back/)).not.toBeInTheDocument();
    await click(/^Add to Route 1/, 'radio');
    expect(screen.getByText('Ali must go back to collect 3.')).toBeInTheDocument();
  });

  it('reads the routes again when the driver is picked, because nobody announces a change', async () => {
    serve({ routes: [route(1, { version: 9, stops: stops('ASSIGNED') })] });
    open([order('a')], [route(1)]);
    await pick('Ali');
    await click('Add to Route 1 (1 stop)', 'radio');
    await press('Add to Route 1');
    expect(sent().version).toBe(9);
  });

  it('does not make a new route when the chosen one has been closed meanwhile', async () => {
    serve({ routes: [route(1)] });
    plan.mockRejectedValue(new ApiError(409, 'ROUTE_CHANGED', 'Route changed, refresh'));
    open([order('a'), order('b')]);
    await pick('Ali');
    await click(/^Add to Route 1/, 'radio');
    serve({ routes: [], nextRouteNo: 2 });
    await press('Add to Route 1');

    expect(await screen.findByText('Route changed, refresh')).toBeInTheDocument();
    expect(await screen.findByText('That route is no longer open. Pick another.')).toBeInTheDocument();
    expect(main()).toBeDisabled();
  });
});

describe('Assign & route: while the server plans', () => {
  const many = Array.from({ length: 150 }, (_, i) => order(`o${i}`, { receiverLat: 43 + i / 100 }));

  it('has no stop limit, says that it can take a minute, and cannot be closed', async () => {
    let answer: (r: PlannedRouteDto) => void = () => {};
    plan.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onClose, onDone } = open(many);
    await pick('Ali');
    await ready();
    await press();

    expect(await screen.findByText('Planning 150 stops, this can take a minute')).toBeInTheDocument();
    expect(main('Planning…')).toBeDisabled();
    expect(main('Cancel')).toBeDisabled();
    expect(screen.getByRole('button', { name: /Bilal/ })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();

    act(() => answer(route(1)));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it('sends one request for a double click', async () => {
    plan.mockReturnValue(new Promise(() => {}));
    open([order('a'), order('b')]);
    await pick('Ali');
    await ready();
    await userEvent.dblClick(main());
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it('takes nobody to the map who has left the page meanwhile', async () => {
    let answer: (r: PlannedRouteDto) => void = () => {};
    plan.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { onDone, unmount } = open([order('a'), order('b')]);
    await pick('Ali');
    await ready();
    await press();
    unmount();
    await act(async () => answer(route(1)));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onDone).not.toHaveBeenCalled();
  });

  it('can be closed at any other time', async () => {
    const { onClose } = open([order('a'), order('b')]);
    await screen.findByRole('button', { name: /Ali/ });
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Assign & route: when it goes wrong', () => {
  const LOST = /may already be saved\. Try again: it will not be made twice/;
  /** What the lists say once the server has saved the route whose answer was lost. */
  const saved = { driver: ALI, route: { id: 'r1', routeNo: 1, routeDate: null } };

  it('sends the very same request again after a lost answer', async () => {
    plan.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const { onDone, refetched } = open([order('a'), order('b', { driver: BILAL }), order('c')]);
    await pick('Ali');
    await click(/^Move 1 from Bilal/, 'checkbox');
    await press();
    expect(await screen.findByRole('alert')).toHaveTextContent(LOST);

    // The route was saved after all, and the lists show it.
    serve({ routes: [route(1)] });
    refetched([order('a', saved), order('b', saved), order('c', saved)]);
    expect(screen.getByText('2 unassigned, will be assigned to Ali')).toBeInTheDocument();
    await press('Try again');

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(sent(1)).toEqual(sent(0));
  });

  it('can still send an Add again when its orders are on the route by now', async () => {
    serve({ routes: [route(1)] });
    plan.mockRejectedValueOnce(new ApiError(502, 'REQUEST_FAILED', 'Request failed (502)'));
    const { refetched } = open([order('a')]);
    await pick('Ali');
    await click(/^Add to Route 1/, 'radio');
    await press('Add to Route 1');
    await screen.findByRole('alert');

    refetched([order('a', saved)]);
    await press('Try again');
    expect(sent(1)).toEqual(sent(0));
  });

  it('makes it a new request once the operator changes something', async () => {
    plan.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    open([order('a'), order('b')]);
    await pick('Ali');
    await ready();
    await press();
    await screen.findByRole('alert');

    await click(/^Fastest route/, 'radio');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await press();
    expect(sent(1).meetDeadlines).toBe(false);
    expect(sent(1).clientKey).not.toBe(sent(0).clientKey);
  });

  it('leaves out the orders the server refused, and names them', async () => {
    plan.mockRejectedValueOnce(
      new ApiError(409, 'ORDERS_CHANGED', 'Some orders changed', {
        orders: [{ id: 'b', orderNo: 'DRZ-b', clientReference: null, reason: 'Cancelled by the customer' }],
      }),
    );
    const { onDone } = open([order('a'), order('b'), order('c')]);
    await pick('Ali');
    await ready();
    await press();

    expect(await screen.findByRole('alert')).toHaveTextContent(/^Nothing was saved/);
    expect(onDone).not.toHaveBeenCalled();
    const out = screen.getByRole('list', { name: '1 cannot be included' });
    expect(out).toHaveTextContent('DRZ-b: Cancelled by the customer');

    await press();
    expect(sent(1).consignmentIds).toEqual(['a', 'c']);
    expect(sent(1).clientKey).not.toBe(sent(0).clientKey);
  });

  it('keeps the tick for the orders that are left after a refusal', async () => {
    plan.mockRejectedValueOnce(
      new ApiError(409, 'ORDERS_CHANGED', 'An order changed', {
        orders: [{ id: 'c', orderNo: 'DRZ-c', clientReference: null, reason: 'Already picked up by Bilal' }],
      }),
    );
    open([order('a'), order('b'), order('c', { driver: BILAL }), order('d', { driver: BILAL })]);
    await pick('Ali');
    await click(/^Move 2 from Bilal/, 'checkbox');
    await press();
    await screen.findByRole('alert');
    await press();
    expect(sent(1)).toMatchObject({ consignmentIds: ['a', 'b', 'd'], moveIds: ['d'] });
  });

  it('shows the server’s own words for a refusal, and builds the next request anew', async () => {
    plan.mockRejectedValueOnce(new ApiError(503, 'SERVICE_UNAVAILABLE', 'Google did not answer. Nothing was saved.'));
    open([order('a'), order('b')]);
    await pick('Ali');
    await ready();
    await press();

    expect(await screen.findByRole('alert')).toHaveTextContent('Google did not answer. Nothing was saved.');
    await press();
    expect(sent(1).clientKey).not.toBe(sent(0).clientKey);
  });

  it('sends the version of now after somebody else changed the route', async () => {
    serve({ routes: [route(1)] });
    plan.mockRejectedValueOnce(new ApiError(409, 'ROUTE_CHANGED', 'Route changed, refresh'));
    open([order('a')]);
    await pick('Ali');
    await click(/^Add to Route 1/, 'radio');
    serve({ routes: [route(1, { version: 5, stops: stops('ASSIGNED') })] });
    await press('Add to Route 1');
    await screen.findByRole('alert');
    await screen.findByRole('radio', { name: 'Add to Route 1 (1 stop)' });

    await press('Add to Route 1');
    expect(sent(1).version).toBe(5);
  });
});
