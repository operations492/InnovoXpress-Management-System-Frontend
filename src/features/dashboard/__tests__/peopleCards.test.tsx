import type { ReactElement, ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import type { DashboardDto, DashboardPosition, DriverDto } from '@/lib/api';
import type { AlertDto } from '@/domain/alerts';
import { AlertsContext } from '@/store/alertsContext';
import type { AlertsValue } from '@/store/alertsContext';
import { AlertsCard } from '../cards/AlertsCard';
import { DriverMapCard } from '../cards/DriverMapCard';
import { LastDeliveriesCard } from '../cards/LastDeliveriesCard';
import { TeamCard } from '../cards/TeamCard';

/* The four cards about people: alerts, where drivers are, the team, and the last deliveries. */

const NOW = Date.now();
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const feed = vi.hoisted(() => ({
  data: undefined as unknown,
  sample: null as unknown,
  failed: false,
  roster: [] as unknown[],
}));

vi.mock('../useDashboard', () => ({
  useSample: () => feed.sample,
  useCard: (select: (d: unknown) => unknown) => {
    const from = feed.sample ?? feed.data;
    return { data: from ? select(from) : undefined, failed: feed.failed };
  },
}));
vi.mock('@/store/DriversProvider', () => ({
  useDriversStore: () => {
    if (feed.sample) throw new Error('no roster in the Add window');
    return { drivers: feed.roster, loading: false, error: null };
  },
}));

// Leaflet needs a real layout; what matters here is whether and with what it is mounted.
vi.mock('@/components/map/MapCanvas', () => ({
  MapCanvas: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
}));
vi.mock('@/components/map/InvalidateOnResize', () => ({ InvalidateOnResize: () => null }));
vi.mock('@/components/map/FitBounds', () => ({
  FitBounds: ({ intent, fitToken }: { intent: string; fitToken: number }) => (
    <i data-testid="fit" data-intent={`${intent}:${fitToken}`} />
  ),
}));
vi.mock('@/features/map/DriverLayer', () => ({
  DriverLayer: ({
    positions,
    colorIndexOf,
    onSelect,
  }: {
    positions: DashboardPosition[];
    colorIndexOf: (id: string) => number | undefined;
    onSelect: (id: string) => void;
  }) =>
    positions.map((p) => (
      <button key={p.driverId} data-colour={colorIndexOf(p.driverId)} onClick={() => onSelect(p.driverId)}>
        {p.name}
      </button>
    )),
}));

function dashboard(p: Partial<DashboardDto> = {}): DashboardDto {
  return {
    day: '2026-12-30',
    byStatus: {},
    fresh: 0,
    customers: [],
    drivers: [],
    history: [],
    failed: [],
    lastDeliveries: [],
    unassigned: { customers: [], rows: [] },
    positions: [],
    ...p,
  };
}

const delivery = (driverId: string, driver: string, min: number) => ({
  id: `order-${driverId}`,
  orderNo: `DRZ-${driverId}`,
  clientReference: driverId === 'd1' ? 'EXT-1' : null,
  receiverName: `Receiver ${driverId}`,
  city: 'Toronto',
  driverId,
  driver,
  at: ago(min),
});

function Where() {
  const at = useLocation();
  return <output>{at.pathname + at.search}</output>;
}

const show = (ui: ReactElement, ctx: Partial<AlertsValue> | null = null) => (
  <MemoryRouter>
    <AlertsContext.Provider value={ctx as AlertsValue | null}>
      {ui}
      <Where />
    </AlertsContext.Provider>
  </MemoryRouter>
);

beforeEach(() => {
  feed.data = dashboard();
  feed.sample = null;
  feed.failed = false;
  feed.roster = [];
});

describe('AlertsCard', () => {
  function alert(id: string, p: Partial<AlertDto>): AlertDto {
    return {
      id,
      rule: 'NEEDS_DRIVER',
      severity: 'WARNING',
      status: 'OPEN',
      openedAt: ago(5),
      notifiedAt: ago(5),
      snoozedUntil: null,
      claimedBy: null,
      claimedAt: null,
      resolvedAt: null,
      resolution: null,
      resolutionNote: null,
      resolvedBy: null,
      lateMinutes: null,
      order: {
        id: `o-${id}`,
        orderNo: `DRZ-${id}`,
        status: 'UNASSIGNED',
        clientName: 'Daraz',
        pickupAfter: ago(60),
        pickupBefore: ago(-60),
        deliverBefore: ago(-240),
      },
      orders: [],
      driver: null,
      facts: { silenceSince: null, lastPositionAt: null },
      ...p,
    };
  }

  const ctx = (p: Partial<AlertsValue> = {}): Partial<AlertsValue> => ({
    open: [],
    meta: { serverNow: ago(0), lastRunAt: ago(0), checkerStale: false, intervalSeconds: 30 },
    loaded: true,
    failed: false,
    nowMs: NOW,
    meId: 'me',
    busyId: null,
    setCentreOpen: vi.fn(),
    setCentreTab: vi.fn(),
    openAssign: vi.fn(),
    ...p,
  });

  const three = [
    alert('a', { rule: 'NEEDS_DRIVER' }),
    alert('b', { rule: 'LATE_DELIVERY', severity: 'CRITICAL' }),
    alert('c', { rule: 'NEEDS_DRIVER' }),
  ];

  it('leaves the snoozed ones out, like the bell', () => {
    render(show(<AlertsCard />, ctx({ open: [three[0], alert('z', { rule: 'LATE_PICKUP', status: 'SNOOZED' })] })));
    expect(screen.getByRole('button', { name: 'Needs a driver 1' })).toBeInTheDocument();
    expect(screen.queryByText(/Late for pickup/)).not.toBeInTheDocument();
  });

  it('draws the first 30 and says how many there are', () => {
    render(show(<AlertsCard />, ctx({ open: Array.from({ length: 31 }, (_, i) => alert(`a${i}`, {})) })));
    expect(screen.getByText('Showing 30 of 31. View more opens them all.')).toBeInTheDocument();
  });

  it('says there is nothing when every alert is snoozed', () => {
    render(show(<AlertsCard />, ctx({ open: [alert('z', { status: 'SNOOZED' })] })));
    expect(screen.getByText('No data found')).toBeInTheDocument();
  });

  it('puts the critical chip first, and a chip filters the card until it is pressed again', async () => {
    const user = userEvent.setup();
    render(show(<AlertsCard />, ctx({ open: three })));
    const chips = () => screen.getAllByRole('button').filter((b) => b.hasAttribute('aria-pressed'));
    expect(chips().map((c) => c.textContent)).toEqual(['Late delivery 1', 'Needs a driver 2']);
    expect(screen.getByText('DRZ-b')).toBeInTheDocument();

    await user.click(chips()[1]);
    expect(chips()[1]).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByText('DRZ-b')).not.toBeInTheDocument();
    expect(screen.getByText('DRZ-a')).toBeInTheDocument();

    await user.click(chips()[1]);
    expect(chips()[1]).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByText('DRZ-b')).toBeInTheDocument();
  });

  it('shows everything again when the last alert of the picked kind is gone', async () => {
    const { rerender } = render(show(<AlertsCard />, ctx({ open: three })));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Late delivery 1' }));
    rerender(show(<AlertsCard />, ctx({ open: [three[0]] })));
    expect(screen.getByText('DRZ-a')).toBeInTheDocument();
  });

  it('keeps the actions of the alert, and View more opens the Alert Centre', async () => {
    const user = userEvent.setup();
    const value = ctx({ open: [three[0]] });
    render(show(<AlertsCard />, value));
    await user.click(screen.getByRole('button', { name: 'Assign' }));
    expect(value.openAssign).toHaveBeenCalledWith('o-a');
    await user.click(screen.getByRole('button', { name: 'View more' }));
    expect(value.setCentreTab).toHaveBeenCalledWith('open');
    expect(value.setCentreOpen).toHaveBeenCalledWith(true);
  });

  it('tells loading, never loaded and a failed refresh apart', () => {
    const none = { meta: null, loaded: false };
    const { rerender } = render(show(<AlertsCard />, ctx(none)));
    expect(screen.getByLabelText('Loading')).toBeInTheDocument();
    rerender(show(<AlertsCard />, ctx({ ...none, failed: true })));
    expect(screen.getByText('Could not load this card.')).toBeInTheDocument();
    rerender(show(<AlertsCard />, ctx({ open: three, loaded: false, failed: true })));
    expect(screen.getByText('DRZ-b')).toBeInTheDocument();
  });

  it('says so when nobody is checking, also with no alert open', () => {
    const meta = { serverNow: ago(0), lastRunAt: ago(30), checkerStale: true, intervalSeconds: 30 };
    render(show(<AlertsCard />, ctx({ meta })));
    expect(screen.getByText(/Alerts haven't been checked since/)).toBeInTheDocument();
    expect(screen.queryByText('No data found')).not.toBeInTheDocument();
  });

  it('is empty for someone without alerts, and shows examples in the Add window', () => {
    const { rerender } = render(show(<AlertsCard />));
    expect(screen.getByText('No data found')).toBeInTheDocument();
    feed.sample = dashboard();
    rerender(show(<AlertsCard />));
    expect(screen.getByText('Late delivery')).toBeInTheDocument();
  });
});

describe('DriverMapCard', () => {
  const position = (driverId: string, name: string, mapColorIndex: number | null): DashboardPosition => ({
    driverId,
    name,
    lat: 43.6,
    lng: -79.6,
    accuracyM: 10,
    speedMps: null,
    headingDeg: null,
    recordedAt: ago(12),
    mapColorIndex,
  });

  let scrollTo: () => void;

  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
          scrollTo = () => act(() => cb([{ isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
      },
    );
    // jsdom performs no layout, so every box is 0 wide.
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
    Reflect.deleteProperty(globalThis, 'IntersectionObserver');
  });

  it('mounts no map when nobody reported a position today', () => {
    render(show(<DriverMapCard />));
    expect(screen.getByText('No data found')).toBeInTheDocument();
    expect(screen.queryByTestId('map')).not.toBeInTheDocument();
  });

  it('waits to be seen, then a pin opens that driver on the Map page', async () => {
    feed.data = dashboard({ positions: [position('d1', 'Ali', 3), position('d2', 'Bilal', null)] });
    render(show(<DriverMapCard />));
    expect(screen.getByText('2 drivers today')).toBeInTheDocument();
    expect(screen.queryByTestId('map')).not.toBeInTheDocument();

    scrollTo();
    expect(screen.getByRole('button', { name: 'Ali' })).toHaveAttribute('data-colour', '3');
    expect(screen.getByRole('button', { name: 'Bilal' })).toHaveAttribute('data-colour', '0');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Bilal' }));
    expect(screen.getByRole('status')).toHaveTextContent('/map?tab=drivers&driver=d2');
  });

  it('frames everyone again for a new driver, never for a new place, and not once the map was touched', () => {
    const [ali, bilal, chen] = [position('d1', 'Ali', 3), position('d2', 'Bilal', 1), position('d3', 'Chen', 2)];
    const framing = () => screen.getByTestId('fit').dataset.intent;
    feed.data = dashboard({ positions: [ali] });
    const { rerender } = render(show(<DriverMapCard />));
    const refresh = (positions: DashboardPosition[]) => {
      feed.data = dashboard({ positions });
      rerender(show(<DriverMapCard />));
    };
    scrollTo();
    const map = screen.getByTestId('map');
    const first = framing();
    refresh([{ ...ali, lat: 43.7 }]);
    expect(framing()).toBe(first);
    refresh([ali, bilal]);
    const second = framing();
    expect(second).not.toBe(first);

    fireEvent.pointerDown(map);
    refresh([ali, bilal, chen]);
    expect(screen.getByRole('button', { name: 'Chen' })).toBeInTheDocument();
    expect(framing()).toBe(second);
    expect(screen.getByTestId('map')).toBe(map);
  });

  it('shows no map in the Add window', () => {
    feed.sample = dashboard({ positions: [position('d1', 'Ali', 3)] });
    render(show(<DriverMapCard />));
    expect(screen.queryByTestId('map')).not.toBeInTheDocument();
    expect(screen.queryByText('No data found')).not.toBeInTheDocument();
  });
});

describe('TeamCard', () => {
  const driver = (id: string, name: string, p: Partial<DriverDto> = {}): DriverDto => ({
    id,
    name,
    code: null,
    mobile: null,
    active: true,
    activeLoad: 0,
    email: null,
    onShift: true,
    shiftStartedAt: null,
    shiftEndedAt: null,
    photoUrl: null,
    loginEmail: null,
    inHouse: false,
    defaultPassword: false,
    ...p,
  });

  it('shows whom the server lists, most orders first, then by name, with the shift the server says', () => {
    // The roster is older: it does not know yet that Zain clocked on and Holding clocked off.
    feed.roster = [
      driver('d1', 'Zain', { onShift: false }),
      driver('d2', 'Ali'),
      driver('d3', 'Holding'),
      driver('d4', 'Idle'),
    ];
    feed.data = dashboard({
      drivers: [
        { id: 'd1', open: 0, onShift: true },
        { id: 'd2', open: 0, onShift: true },
        { id: 'd3', open: 4, onShift: false },
      ],
    });
    render(show(<TeamCard />));
    const rows = screen.getAllByRole('link').filter((l) => l.getAttribute('href')?.startsWith('/tasks'));
    expect(rows.map((r) => r.title)).toEqual(['Holding', 'Ali', 'Zain']);
    expect(rows[0]).toHaveTextContent(/Off shift4$/);
    expect(rows[1]).not.toHaveTextContent('Off shift');
    expect(rows[0]).toHaveAttribute('href', '/tasks?board=active&driverId=d3&who=Holding');
  });

  it('needs no roster in the Add window', () => {
    feed.sample = dashboard({ lastDeliveries: [delivery('d1', 'Ali', 5)], drivers: [{ id: 'd1', open: 7, onShift: true }] });
    render(show(<TeamCard />));
    expect(screen.getByTitle('Ali')).toHaveTextContent('7');
  });
});

describe('LastDeliveriesCard', () => {
  it('opens the order from the row and from the keyboard', async () => {
    const user = userEvent.setup();
    const openOrder = vi.fn();
    feed.data = dashboard({ lastDeliveries: [delivery('d1', 'Ali', 24), delivery('d2', 'Bilal', 130)] });
    render(show(<LastDeliveriesCard />, { openOrder }));

    const row = screen.getByRole('row', { name: /Receiver d1/ });
    expect(within(row).getByText('24 min ago')).toBeInTheDocument();
    expect(within(row).getByTitle(/^Receiver d1, Toronto\s+EXT-1$/)).toHaveTextContent('Receiver d1, Toronto');

    await user.click(within(row).getByText('24 min ago'));
    expect(openOrder.mock.calls).toEqual([['order-d1']]);

    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(openOrder.mock.calls).toEqual([['order-d1'], ['order-d2']]);
  });

  it('says when nothing was delivered yet, and when the numbers never came', () => {
    const { rerender } = render(show(<LastDeliveriesCard />));
    expect(screen.getByText('No data found')).toBeInTheDocument();
    feed.data = undefined;
    feed.failed = true;
    rerender(show(<LastDeliveriesCard />));
    expect(screen.getByText('Could not load this card.')).toBeInTheDocument();
  });
});
