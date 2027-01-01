import type { ReactNode } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/queryClient';
import type { DriverLatestDto, ShiftDto } from '@/lib/api';
import { ShiftsMap } from '../components/ShiftsMap';
import { ago, ended, server, shift, startServer } from './fakeShifts';

const fitBounds = vi.hoisted(() => vi.fn());

vi.mock('@/components/map/MapCanvas', () => ({
  MapCanvas: ({ children }: { children: ReactNode }) => <div data-testid="map">{children}</div>,
}));
vi.mock('@/components/map/InvalidateOnResize', () => ({ InvalidateOnResize: () => null }));
vi.mock('react-leaflet', () => ({
  useMap: () => ({ invalidateSize: vi.fn(), fire: vi.fn(), fitBounds }),
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
  Marker: ({
    position,
    eventHandlers,
    children,
  }: {
    position: [number, number];
    eventHandlers?: { click: () => void };
    children?: ReactNode;
  }) => (
    <button data-testid="pin" data-at={position.join()} onClick={eventHandlers?.click}>
      {children}
    </button>
  ),
}));
vi.stubGlobal('ResizeObserver', class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const at = (s: ShiftDto, lat: number, seconds: number): DriverLatestDto => ({
  driverId: s.driver.id,
  name: s.driver.name,
  lat,
  lng: -79.5,
  accuracyM: 8.4,
  speedMps: null,
  headingDeg: null,
  recordedAt: ago(seconds / 60),
});

const bilal = shift('r1', 'Bilal Ahmed', {
  startedAt: ago(60),
  startPoint: { lat: 43.1, lng: -79.1, accuracyM: null, fixAt: ago(60) },
});
const omar = shift('r2', 'Omar Khan', { startedAt: ago(30) });

const pins = () => screen.queryAllByTestId('pin').map((p) => p.dataset.at);
const onSelect = vi.fn();
const tree = (selected: ShiftDto | null) => (
  <AppProviders>
    <ShiftsMap running={[bilal, omar]} selected={selected} offset={0} onSelect={onSelect} />
  </AppProviders>
);

describe('the map of the shifts', () => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeAll(() => {
    // jsdom lays nothing out, and there is no map without a size.
    for (const side of ['clientWidth', 'clientHeight']) {
      Object.defineProperty(HTMLElement.prototype, side, { configurable: true, get: () => 400 });
    }
  });
  afterAll(() => {
    for (const [side, was] of Object.entries({ clientWidth: width, clientHeight: height })) {
      if (was) Object.defineProperty(HTMLElement.prototype, side, was);
      else Reflect.deleteProperty(HTMLElement.prototype, side);
    }
  });
  beforeEach(() => {
    queryClient.clear();
    vi.clearAllMocks();
    startServer();
  });
  afterEach(cleanup);

  it('shows every running driver, and names those without a live place', async () => {
    server.positions = [at(bilal, 43.2, 20), at(shift('r9', 'Somebody Else'), 43.9, 5)];
    render(tree(null));
    await waitFor(() => expect(pins()).toEqual(['43.2,-79.5']));
    expect(screen.getByText('No live location: Omar Khan')).toBeInTheDocument();
    await userEvent.click(screen.getByText('Bilal Ahmed, Dynacare'));
    expect(onSelect).toHaveBeenCalledWith('r1');
  });

  it('shows where a running shift started and where the driver is now', async () => {
    server.positions = [at(bilal, 43.2, 20)];
    const view = render(tree(null));
    await waitFor(() => expect(pins()).toHaveLength(1));
    const map = screen.getByTestId('map');
    view.rerender(tree(bilal));
    expect(pins()).toEqual(['43.1,-79.1', '43.2,-79.5']);
    expect(screen.getByText('43.200000, -79.500000')).toBeInTheDocument();
    expect(screen.getByText(/^Seen 2\d s ago$/)).toBeInTheDocument();
    // The same map goes on: nothing is drawn or joined again.
    expect(screen.getByTestId('map')).toBe(map);
  });

  it('shows the last known place, with its time, of a driver who is silent', async () => {
    server.lastPosition = { ...at(omar, 43.3, 0), recordedAt: '2026-01-05T14:02:13.000Z' };
    render(tree(omar));
    expect(await screen.findByText('Last seen Jan 5, 9:02:13 AM')).toBeInTheDocument();
    expect(pins()).toEqual(['43.3,-79.5']);
    expect(screen.getByText('Location not recorded')).toBeInTheDocument();
  });

  it('says so when a driver was never seen', async () => {
    render(tree(omar));
    expect(await screen.findAllByText('No location yet')).toHaveLength(2);
    expect(pins()).toEqual([]);
  });

  it('shows both ends of a shift that is over, and asks for no live place', async () => {
    const point = { accuracyM: 5, fixAt: null };
    render(
      tree(
        ended('e1', 'Ali Raza', {
          startPoint: { lat: 43.4, lng: -79.4, ...point },
          endPoint: { lat: 43.5, lng: -79.6, ...point },
        } as Partial<ShiftDto>),
      ),
    );
    await waitFor(() => expect(pins()).toEqual(['43.4,-79.4', '43.5,-79.6']));
    expect(fitBounds).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Driver')).not.toBeInTheDocument();
    expect(server.calls.some((c) => c.what.includes('/locations/latest'))).toBe(false);
  });
});
