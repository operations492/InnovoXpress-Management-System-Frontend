import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { queryClient } from '@/lib/queryClient';
import { MapPage } from '../MapPage';

/*
 * A smoke test over the wiring. The rules themselves live in mapView.test.ts —
 * this only proves the page renders, the sidebar is driven by the one payload,
 * and clicking through works.
 *
 * Leaflet is mocked wholesale, following features/tasks/__tests__/AddressField.test.tsx:
 * it needs real layout to do anything useful, which jsdom does not provide.
 */

vi.mock('react-leaflet', () => ({
  MapContainer: ({ children }: { children?: React.ReactNode }) => (
    <div data-testid="map">{children}</div>
  ),
  TileLayer: () => null,
  Marker: () => null,
  Polyline: () => null,
  Tooltip: () => null,
  useMap: () => ({
    on: vi.fn(),
    off: vi.fn(),
    once: vi.fn(),
    fitBounds: vi.fn(),
    // Shift-drag selection suspends panning while the rectangle is drawn, and
    // converts its two pixel corners to geography on release.
    dragging: { enable: vi.fn(), disable: vi.fn() },
    boxZoom: { enable: vi.fn(), disable: vi.fn() },
    containerPointToLatLng: () => ({ lat: 31.5, lng: 74.35 }),
    setView: vi.fn(),
    getSize: () => ({ x: 800, y: 600 }),
    // Re-centring keeps the operator's zoom, so this is the usual path.
    panTo: vi.fn(),
    invalidateSize: vi.fn(),
    getContainer: () => document.createElement('div'),
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }),
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: () => ({}),
    latLngBounds: () => ({ getCenter: () => ({ lat: 31.5204, lng: 74.3587 }) }),
  },
}));

const ME = {
  id: 'test-user-id',
  email: 'admin@test.local',
  name: 'Test Admin',
  role: 'admin',
  active: true,
  driver: null,
};

const pin = (over: Record<string, unknown> = {}) => ({
  id: 'p1',
  orderNo: 'DRZ-1',
  status: 'UNASSIGNED',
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
  deliverBefore: '2026-08-18T09:00:00.000Z',
  driver: null,
  ...over,
});

const ASSIGNED = pin({
  id: 'p2',
  orderNo: 'DRZ-2',
  status: 'ASSIGNED',
  receiverLine1: '55 Reserve Road',
  receiverName: 'Fitness First',
  driver: { id: 'd1', name: 'Ahsan Iqbal', colorIndex: 2 },
});

/** The full record behind the first pin, for the windows that need more than a pin. */
const party = (line1: string, city: string) => ({
  name: 'Sana Yousaf',
  phone: null,
  email: null,
  line1,
  province: 'ON',
  city,
  postcode: null,
  lat: 31.47,
  lng: 74.41,
});

const DETAIL = {
  id: 'p1',
  orderNo: 'DRZ-1',
  clientReference: null,
  client: { id: 'c1', name: 'Daraz', code: 'DRZ' },
  driver: null,
  status: 'UNASSIGNED',
  statusLabel: 'Unassigned',
  priority: 'NORMAL',
  taskType: 'DELIVERY',
  sender: party('1 Warehouse Way', 'Mississauga'),
  receiver: party('88 Christie Street', 'Lahore'),
  pickupAfter: '2026-08-18T07:00:00.000Z',
  pickupBefore: '2026-08-18T08:00:00.000Z',
  deliverAfter: '2026-08-18T08:00:00.000Z',
  deliverBefore: '2026-08-18T09:00:00.000Z',
  assignedAt: null,
  pickedUpAt: null,
  deliveredAt: null,
  generalNote: null,
  serviceLevel: null,
  freightItem: null,
  additionalServices: [],
  items: [],
  totals: { qty: 0, weightLb: 0, cubic: 0 },
  proofs: [],
  timeline: [],
  createdAt: '2026-08-17T07:00:00.000Z',
  updatedAt: '2026-08-17T07:00:00.000Z',
};

const DRIVERS = [
  {
    id: 'd1',
    name: 'Ahsan Iqbal',
    code: 'DRV-1',
    active: true,
    onShift: true,
    colorIndex: 2,
    assignedCount: 1,
  },
];

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  );

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  /*
   * The page persists tab and driver in the URL so a reload survives, and
   * BrowserRouter reads window.history — which is shared across tests in a file.
   * Without this reset, a test that opened the DRIVERS tab leaves ?tab=drivers
   * behind and the next test starts on the wrong tab.
   */
  window.history.replaceState({}, '', '/map');
  // jsdom has no ResizeObserver, which InvalidateOnResize needs.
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
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/auth/me')) return json({ user: ME });
      if (url.includes('/api/map/drivers')) return json({ data: DRIVERS });
      if (url.includes('/api/map/pins')) {
        return json({
          data: [pin(), ASSIGNED],
          meta: {
            counts: { unassigned: 1, assigned: 1, completed: 0 },
            byStatus: { UNASSIGNED: 1, ASSIGNED: 1 },
            byDriver: { d1: 1 },
            unmappable: 0,
            total: 2,
            returned: 2,
            truncated: false,
          },
        });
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

describe('MapPage', () => {
  it('shows the tab counts from the payload', async () => {
    renderMap();

    // Wait for the payload first — the tabs render with zeroes before it lands.
    await screen.findByText('88 Christie Street');

    // Queried by accessible name: "Unassigned" also appears in the map legend.
    const tab = screen.getByRole('button', { name: 'Unassigned tasks' });
    expect(within(tab).getByText('1')).toBeInTheDocument();
    expect(
      within(screen.getByRole('button', { name: 'Completed tasks' })).getByText('0'),
    ).toBeInTheDocument();
  });

  it('lists the unassigned task, not the assigned one', async () => {
    renderMap();

    expect(await screen.findByText('88 Christie Street')).toBeInTheDocument();
    expect(screen.queryByText('55 Reserve Road')).not.toBeInTheDocument();
  });

  it('switches to the Assigned tab without another request', async () => {
    const user = userEvent.setup();
    renderMap();
    await screen.findByText('88 Christie Street');

    const before = (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Assigned tasks' }));

    expect(await screen.findByText('55 Reserve Road')).toBeInTheDocument();
    expect(screen.queryByText('88 Christie Street')).not.toBeInTheDocument();
    // The whole point of the single-fetch design: tabs are client-side.
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(
      before,
    );
  });

  it('opens the widget when a row is clicked', async () => {
    const user = userEvent.setup();
    renderMap();

    await user.click(await screen.findByText('88 Christie Street'));

    const widget = await screen.findByRole('dialog', { name: 'Task details' });
    expect(within(widget).getByText('Quantity: 3')).toBeInTheDocument();
    expect(within(widget).getByText('Unassigned')).toBeInTheDocument();
    // Unassigned, so it offers assignment rather than an edit.
    expect(within(widget).getByRole('button', { name: 'Assign Driver' })).toBeInTheDocument();
  });

  it('changes the status of the clicked order, through the card', async () => {
    const user = userEvent.setup();
    const page = globalThis.fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/consignments/override-status')) {
          return json({
            status: 'CANCELLED',
            updated: ['p1'],
            skipped: [],
            failed: [],
            counts: { requested: 1, updated: 1, skipped: 0, failed: 0 },
          });
        }
        if (url.endsWith('/api/consignments/p1')) return json(DETAIL);
        // The page's own reads as in every other test here. What only the card
        // asks for (quotes, documents, notes) is not found, and it copes.
        if (/\/api\/(auth|map|alerts)\b/.test(url)) return page(input, init);
        return json({ error: { code: 'NOT_FOUND', message: url } }, 404);
      }),
    );
    renderMap();

    await user.click(await screen.findByText('88 Christie Street'));
    await user.click(await screen.findByRole('button', { name: 'Edit Task' }));
    await user.click(await screen.findByRole('button', { name: 'More' }));
    // A checked click on purpose: an open dialog turns pointer events off for
    // everything outside it, and a menu drawn there cannot be clicked at all.
    await user.click(await screen.findByRole('button', { name: 'Change Status' }));

    const win = await screen.findByRole('dialog', { name: 'Change status of DRZ-1' });
    await user.click(within(win).getByRole('radio', { name: 'Cancelled' }));
    await user.type(within(win).getByRole('textbox', { name: 'Reason' }), 'Customer cancelled');
    await user.click(within(win).getByRole('button', { name: 'Change to Cancelled' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Change status/ })).toBeNull());
    const calls = (globalThis.fetch as unknown as { mock: { calls: [unknown, RequestInit?][] } }).mock.calls;
    const sent = calls.filter(([url]) => String(url).endsWith('/override-status'));
    expect(sent).toHaveLength(1);
    expect(JSON.parse(String(sent[0][1]?.body))).toMatchObject({
      consignmentIds: ['p1'],
      status: 'CANCELLED',
      reason: 'Customer cancelled',
    });
  });

  it('shows the driver roster with its task count', async () => {
    const user = userEvent.setup();
    renderMap();
    await screen.findByText('88 Christie Street');

    await user.click(screen.getByRole('button', { name: /drivers/i }));

    expect(await screen.findByText('Ahsan Iqbal')).toBeInTheDocument();
    expect(screen.getByText('1 assigned')).toBeInTheDocument();
  });

  it('expands a driver to their tasks and filters the map', async () => {
    const user = userEvent.setup();
    renderMap();
    await screen.findByText('88 Christie Street');

    await user.click(screen.getByRole('button', { name: /drivers/i }));
    await user.click(await screen.findByText('Ahsan Iqbal'));

    // Their task appears regardless of which sub-tab was open.
    expect(await screen.findByText('55 Reserve Road')).toBeInTheDocument();
    // And the unassigned one is filtered out of the map's set.
    expect(screen.queryByText('88 Christie Street')).not.toBeInTheDocument();
  });

  it('forgets the driver when leaving the DRIVERS tab', async () => {
    const user = userEvent.setup();
    renderMap();
    await screen.findByText('88 Christie Street');

    await user.click(screen.getByRole('button', { name: /drivers/i }));
    await user.click(await screen.findByText('Ahsan Iqbal'));
    await screen.findByText('55 Reserve Road');

    await user.click(screen.getByRole('button', { name: 'Tasks' }));

    // Back to everything, by status.
    expect(await screen.findByText('88 Christie Street')).toBeInTheDocument();
  });
});
