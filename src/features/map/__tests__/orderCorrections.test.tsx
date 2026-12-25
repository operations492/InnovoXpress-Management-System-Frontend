import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import type { BulkAssignResultDto } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import type { TaskFormValues } from '@/domain/schemas';
import type { Task, TaskItem } from '@/domain/types';
import { MapPage } from '../MapPage';

/*
 * Correcting an order from the dispatch map: change its status, edit it at any
 * status, and who may still be assigned.
 *
 * The page's own part is the wiring, so the windows it opens are stood in for
 * here. Each has its own tests; what this file holds is that the map opens the
 * right one, for the right order, with everything the operator typed.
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
    setView: vi.fn(),
    getSize: () => ({ x: 800, y: 600 }),
    panTo: vi.fn(),
    invalidateSize: vi.fn(),
    getContainer: () => document.createElement('div'),
    latLngToContainerPoint: () => ({ x: 0, y: 0 }),
  }),
}));

vi.mock('leaflet', () => ({
  default: {
    divIcon: () => ({}),
    latLngBounds: () => ({ getCenter: () => ({ lat: 43.65, lng: -79.38 }) }),
  },
}));

vi.mock('@/components/map/RectangleSelect', () => ({
  /** Pressing it drags a box over the whole map. */
  RectangleSelect: ({ enabled, onSelect }: { enabled?: boolean; onSelect: (box: object, additive: boolean) => void }) => (
    <button
      data-testid="lasso"
      onClick={() => onSelect({ north: 90, south: -90, east: 180, west: -180 }, false)}
    >
      {enabled ? 'on' : 'off'}
    </button>
  ),
}));

interface CardProps {
  open: boolean;
  task: Task | null;
  onSave: (
    id: string,
    values: TaskFormValues,
    items: TaskItem[],
    editReason?: string,
  ) => Promise<boolean> | void;
  onChangeStatus: (id: string) => void;
}

const VALUES = { generalNote: 'Side door' } as unknown as TaskFormValues;
const saved = vi.fn();

vi.mock('@/features/tasks/components/TaskCardModal', () => ({
  TaskCardModal: ({ open, task, onSave, onChangeStatus }: CardProps) =>
    open && task ? (
      <div role="dialog" aria-label="Task card">
        <span>{task.orderNo}</span>
        <button onClick={() => onChangeStatus(task.id)}>Change Status</button>
        <button
          onClick={() =>
            void Promise.resolve(onSave(task.id, VALUES, task.items, 'Customer moved')).then(saved)
          }
        >
          Save
        </button>
      </div>
    ) : null,
}));

interface StatusProps {
  open: boolean;
  tasks: Task[];
  onClose: () => void;
}

/** Every list the window was given, to tell a new selection from the same one. */
const statusLists: Task[][] = [];

vi.mock('@/features/tasks/components/ChangeStatusModal', () => ({
  ChangeStatusModal: ({ open, tasks, onClose }: StatusProps) => {
    if (!open) return null;
    statusLists.push(tasks);
    return (
      <div role="dialog" aria-label="Change status">
        <span>{tasks.map((t) => `${t.orderNo} ${t.status}`).join(', ') || 'no orders'}</span>
        <button onClick={onClose}>Close status</button>
      </div>
    );
  },
}));

vi.mock('@/features/tasks/components/DriverAssignPopover', () => ({
  DriverAssignPopover: ({
    open,
    consignmentId,
    onAssign,
  }: {
    open: boolean;
    consignmentId?: string | null;
    onAssign: (driverId: string) => void;
  }) =>
    open ? (
      <div role="dialog" aria-label="Pick a driver">
        <button onClick={() => onAssign('d1')}>Give {consignmentId ?? 'many'} to Ahsan</button>
      </div>
    ) : null,
}));

const update = vi.fn();

vi.mock('@/features/tasks/hooks/useTaskActions', async (original) => {
  const real = await original<typeof import('@/features/tasks/hooks/useTaskActions')>();
  // Only the save is stood in for: assigning must run for real, because the
  // server's refusal is what opens Reinstate & assign.
  return { ...real, useTaskActions: () => ({ ...real.useTaskActions(), update }) };
});

const ME = {
  id: 'test-user-id',
  email: 'admin@test.local',
  name: 'Test Admin',
  role: 'admin',
  active: true,
  driver: null,
};

const AHSAN = { id: 'd1', name: 'Ahsan Iqbal', colorIndex: 2 };

const pin = (id: string, status: string, driver: typeof AHSAN | null, over = {}) => ({
  id,
  orderNo: `DRZ-${id}`,
  status,
  taskType: 'DELIVERY',
  priority: 'NORMAL',
  lat: 43.65,
  lng: -79.38,
  senderLat: 43.6,
  senderLng: -79.6,
  receiverLat: 43.65,
  receiverLng: -79.38,
  clientName: 'Daraz',
  senderName: 'Daraz Hub',
  senderLine1: '1 Warehouse Way',
  senderProvince: 'ON',
  senderCity: 'Mississauga',
  receiverName: 'Sana Yousaf',
  // One address per order, so a row can be found by it.
  receiverLine1: `${status} street`,
  receiverProvince: 'ON',
  receiverCity: 'Toronto',
  totalQty: 3,
  pickupAfter: null,
  deliverBefore: '2026-08-18T09:00:00.000Z',
  driver,
  ...over,
});

const PINS = [
  pin('waiting', 'UNASSIGNED', null),
  pin('moving', 'AT_PICKUP', AHSAN),
  pin('done', 'DELIVERED', AHSAN),
  pin('failed', 'FAILED', null),
  pin('failedHeld', 'FAILED', AHSAN, { receiverLine1: 'FAILED held street' }),
  pin('cancelled', 'CANCELLED', null),
];

/** What the server answers next; a test may change it. */
let pins = PINS;
/** The orders the next bulk assign refuses, with the server's reason. */
let refusals: BulkAssignResultDto['failed'] = [];
/** Refuses the whole bulk assign, with this message. */
let assignRefused: string | null = null;

const DRIVERS = [
  { ...AHSAN, code: 'DRV-1', active: true, onShift: true, assignedCount: 1 },
];

const party = (line1: string) => ({
  name: 'Sana Yousaf',
  phone: null,
  email: null,
  line1,
  province: 'ON',
  city: 'Toronto',
  postcode: null,
  lat: 43.65,
  lng: -79.38,
});

const detail = (id: string) => {
  const p = PINS.find((x) => x.id === id)!;
  return {
    id,
    orderNo: p.orderNo,
    clientReference: null,
    client: { id: 'c1', name: 'Daraz', code: 'DRZ' },
    driver: p.driver ? { id: 'd1', name: 'Ahsan Iqbal', code: 'DRV-1', mobile: null } : null,
    status: p.status,
    statusLabel: p.status,
    priority: 'NORMAL',
    taskType: 'DELIVERY',
    sender: party('1 Warehouse Way'),
    receiver: party(p.receiverLine1),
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
};

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }),
  );

const REFUSED = 'This order is cancelled. Reinstate it to assign a driver.';

beforeEach(() => {
  queryClient.clear();
  localStorage.clear();
  pins = PINS;
  refusals = [];
  assignRefused = null;
  statusLists.length = 0;
  saved.mockReset();
  update.mockReset().mockResolvedValue(true);
  window.history.replaceState({}, '', '/map');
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
      if (/\/assign-bulk$/.test(url)) {
        if (assignRefused) return json({ error: { code: 'CONFLICT', message: assignRefused } }, 409);
        const { consignmentIds } = JSON.parse(String(init?.body)) as { consignmentIds: string[] };
        const assigned = consignmentIds.filter((id) => !refusals.some((r) => r.id === id));
        return json({
          assigned,
          failed: refusals,
          counts: { requested: consignmentIds.length, assigned: assigned.length, failed: refusals.length },
        });
      }
      if (url.includes('/api/map/drivers')) return json({ data: DRIVERS });
      if (url.includes('/api/map/pins')) {
        return json({
          data: pins,
          meta: {
            counts: { unassigned: 1, assigned: 1, completed: 4 },
            byStatus: {},
            byDriver: { d1: 1 },
            unmappable: 0,
            total: pins.length,
            returned: pins.length,
            truncated: false,
          },
        });
      }
      if (/\/assign$/.test(url)) {
        return json({ error: { code: 'CANCELLATION_ON_FILE', message: REFUSED } }, 409);
      }
      const one = /\/api\/consignments\/(\w+)$/.exec(url)?.[1];
      if (one && PINS.some((p) => p.id === one)) return json(detail(one));
      return json({ data: [], meta: {} });
    }),
  );
});

type Tab = 'Unassigned tasks' | 'Assigned tasks' | 'Completed tasks';

async function openWidget(tab: Tab, line1: string) {
  const user = userEvent.setup();
  render(
    <AppProviders>
      <MapPage />
    </AppProviders>,
  );
  await screen.findByText('UNASSIGNED street');
  await user.click(screen.getByRole('button', { name: tab }));
  await user.click(await screen.findByText(line1));
  const widget = await screen.findByRole('dialog', { name: 'Task details' });
  return { user, widget };
}

describe('Change status from the map', () => {
  it('leaves the card and opens the window for that order', async () => {
    const { user, widget } = await openWidget('Completed tasks', 'DELIVERED street');
    await user.click(within(widget).getByRole('button', { name: 'Edit Task' }));
    await user.click(await screen.findByRole('button', { name: 'Change Status' }));

    const win = await screen.findByRole('dialog', { name: 'Change status' });
    expect(within(win).getByText('DRZ-done DELIVERED')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Task card' })).not.toBeInTheDocument();
  });

  it('keeps shift-drag selection off while the window is open', async () => {
    const { user, widget } = await openWidget('Assigned tasks', 'AT_PICKUP street');
    expect(screen.getByTestId('lasso')).toHaveTextContent('on');

    await user.click(within(widget).getByRole('button', { name: 'Edit Task' }));
    await user.click(await screen.findByRole('button', { name: 'Change Status' }));
    await screen.findByRole('dialog', { name: 'Change status' });
    expect(screen.getByTestId('lasso')).toHaveTextContent('off');

    await user.click(screen.getByRole('button', { name: 'Close status' }));
    expect(screen.queryByRole('dialog', { name: 'Change status' })).not.toBeInTheDocument();
    expect(screen.getByTestId('lasso')).toHaveTextContent('on');
  });

  it('gives the window the same list when the map refetches behind it', async () => {
    const { user, widget } = await openWidget('Assigned tasks', 'AT_PICKUP street');
    await user.click(within(widget).getByRole('button', { name: 'Edit Task' }));
    await user.click(await screen.findByRole('button', { name: 'Change Status' }));
    await screen.findByText('DRZ-moving AT_PICKUP');
    const renders = statusLists.length;
    const before = statusLists.at(-1);

    // Someone else's order moves: the page renders again, this order did not change.
    pins = [...PINS, pin('other', 'ASSIGNED', AHSAN)];
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['consignments'] });
    });
    await waitFor(() => expect(statusLists.length).toBeGreaterThan(renders));
    expect(statusLists.at(-1)).toBe(before);
  });
});

describe('Other orders at the same address', () => {
  it('are named by their External ID when they have one', async () => {
    pins = [
      ...PINS,
      pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street', clientReference: 'PO-1001' }),
    ];
    const { user, widget } = await openWidget('Unassigned tasks', 'UNASSIGNED street');

    const other = within(widget).getByRole('button', { name: 'PO-1001' });
    expect(other).toHaveAttribute('title', 'DRZ-waiting2');
    await user.click(other);
    expect(await screen.findByRole('button', { name: 'DRZ-waiting' })).toBeInTheDocument();
  });
});

describe('Edit from the map', () => {
  it.each<[Tab, string]>([
    ['Unassigned tasks', 'UNASSIGNED street'],
    ['Assigned tasks', 'AT_PICKUP street'],
    ['Completed tasks', 'DELIVERED street'],
    ['Completed tasks', 'FAILED street'],
    ['Completed tasks', 'CANCELLED street'],
  ])('is offered under %s for %s', async (tab, line1) => {
    const { widget } = await openWidget(tab, line1);
    expect(within(widget).getByRole('button', { name: 'Edit Task' })).toBeInTheDocument();
  });

  it('is offered on the row of an order that has started', async () => {
    const { user } = await openWidget('Assigned tasks', 'AT_PICKUP street');
    await user.click(screen.getByRole('button', { name: 'Edit DRZ-moving' }));
    expect(await screen.findByRole('dialog', { name: 'Task card' })).toHaveTextContent('DRZ-moving');
  });

  it('passes the reason on, and hands the answer back to the card', async () => {
    update.mockResolvedValue(false);
    const { user, widget } = await openWidget('Assigned tasks', 'AT_PICKUP street');
    await user.click(within(widget).getByRole('button', { name: 'Edit Task' }));
    await user.click(await screen.findByRole('button', { name: 'Save' }));

    expect(update).toHaveBeenCalledWith('moving', VALUES, [], 'Customer moved');
    // False means refused: the card stays open on what was typed.
    await waitFor(() => expect(saved).toHaveBeenCalledWith(false));
    expect(screen.getByRole('dialog', { name: 'Task card' })).toBeInTheDocument();
  });
});

describe('Assign from the map', () => {
  it('is not offered on a Failed order that has no driver', async () => {
    const { widget } = await openWidget('Completed tasks', 'FAILED street');
    expect(within(widget).queryByRole('button', { name: 'Assign Driver' })).not.toBeInTheDocument();
    // The row falls back to Edit, like any order that cannot be assigned.
    expect(screen.queryByRole('button', { name: 'Assign driver to DRZ-failed' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit DRZ-failed' })).toBeInTheDocument();
  });

  it('leads to Reinstate & assign on a Cancelled order', async () => {
    const { user, widget } = await openWidget('Completed tasks', 'CANCELLED street');
    expect(screen.getByRole('button', { name: 'Assign driver to DRZ-cancelled' })).toBeInTheDocument();

    await user.click(within(widget).getByRole('button', { name: 'Assign Driver' }));
    await user.click(await screen.findByRole('button', { name: 'Give cancelled to Ahsan' }));

    expect(await screen.findByText(REFUSED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reinstate & assign' })).toBeInTheDocument();
  });
});

describe('Orders caught by shift-drag', () => {
  async function lasso(tab: Tab, line1: string) {
    const user = userEvent.setup();
    render(
      <AppProviders>
        <MapPage />
      </AppProviders>,
    );
    await screen.findByText('UNASSIGNED street');
    await user.click(screen.getByRole('button', { name: tab }));
    await screen.findByText(line1);
    await user.click(screen.getByTestId('lasso'));
    const bar = (await screen.findByText(/^\d+ selected$/)).parentElement as HTMLElement;
    return { user, bar };
  }

  it('offers no driver and no route for orders that are closed off or delivered', async () => {
    const { bar } = await lasso('Completed tasks', 'FAILED street');
    expect(within(bar).getByText('4 selected')).toBeInTheDocument();
    for (const name of ['Assign', 'Unassign', 'Assign & route']) {
      expect(within(bar).getByRole('button', { name })).toBeDisabled();
    }
    expect(within(bar).getByRole('button', { name: 'Unselect' })).toBeEnabled();
  });

  it('offers both for orders that can still be assigned', async () => {
    pins = [...PINS, pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street' })];
    const { bar } = await lasso('Unassigned tasks', 'second street');
    expect(within(bar).getByRole('button', { name: 'Assign' })).toBeEnabled();
    expect(within(bar).getByRole('button', { name: 'Assign & route' })).toBeEnabled();
  });

  it('gives the server’s reason for each order it refused, and keeps those selected', async () => {
    pins = [...PINS, pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street' })];
    refusals = [{ id: 'waiting2', orderNo: 'DRZ-waiting2', code: 'CANCELLATION_ON_FILE', message: REFUSED }];
    const { user, bar } = await lasso('Unassigned tasks', 'second street');
    await user.click(within(bar).getByRole('button', { name: 'Assign' }));
    await user.click(await screen.findByRole('button', { name: 'Give many to Ahsan' }));

    expect(await screen.findByText(`Assigned 1 of 2. Skipped: DRZ-waiting2 (${REFUSED})`)).toBeInTheDocument();
    expect(await screen.findByText('1 selected')).toBeInTheDocument();
  });

  it('names an order by its External ID when it has one', async () => {
    pins = [
      ...PINS,
      pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street', clientReference: 'PO-1001' }),
    ];
    refusals = [
      {
        id: 'waiting2',
        orderNo: 'DRZ-waiting2',
        clientReference: 'PO-1001',
        code: 'CANCELLATION_ON_FILE',
        message: REFUSED,
      },
    ];
    const { user, bar } = await lasso('Unassigned tasks', 'second street');
    expect(screen.getByRole('button', { name: 'Assign driver to PO-1001' })).toBeInTheDocument();
    await user.click(within(bar).getByRole('button', { name: 'Assign' }));
    await user.click(await screen.findByRole('button', { name: 'Give many to Ahsan' }));

    expect(await screen.findByText(`Assigned 1 of 2. Skipped: PO-1001 (${REFUSED})`)).toBeInTheDocument();
  });

  it('says why when nothing was assigned at all, and keeps the selection', async () => {
    pins = [...PINS, pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street' })];
    assignRefused = 'Ahsan Iqbal is not on shift.';
    const { user, bar } = await lasso('Unassigned tasks', 'second street');
    await user.click(within(bar).getByRole('button', { name: 'Assign' }));
    await user.click(await screen.findByRole('button', { name: 'Give many to Ahsan' }));

    expect(await screen.findByText('Could not assign: Ahsan Iqbal is not on shift.')).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
  });

  it('lets the selection go once every order has its driver', async () => {
    pins = [...PINS, pin('waiting2', 'UNASSIGNED', null, { receiverLine1: 'second street' })];
    const { user, bar } = await lasso('Unassigned tasks', 'second street');
    await user.click(within(bar).getByRole('button', { name: 'Assign' }));
    await user.click(await screen.findByRole('button', { name: 'Give many to Ahsan' }));

    expect(await screen.findByText('Assigned 2 orders')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/ selected$/)).not.toBeInTheDocument());
  });
});

describe('A driver under the DRIVERS tab', () => {
  it('lists only the orders still open', async () => {
    const user = userEvent.setup();
    render(
      <AppProviders>
        <MapPage />
      </AppProviders>,
    );
    await screen.findByText('UNASSIGNED street');
    await user.click(screen.getByRole('button', { name: /drivers/i }));
    await user.click(await screen.findByText('Ahsan Iqbal'));

    expect(await screen.findByText('AT_PICKUP street')).toBeInTheDocument();
    expect(screen.queryByText('DELIVERED street')).not.toBeInTheDocument();
    // A Failed order keeps its driver for the record; it is not work they carry.
    expect(screen.queryByText('FAILED held street')).not.toBeInTheDocument();
  });
});
