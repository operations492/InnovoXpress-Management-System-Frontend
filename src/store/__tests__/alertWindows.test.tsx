import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AppProviders } from '@/app/providers';
import { TopNav } from '@/components/TopNav/TopNav';
import type { AlertDto, OrderMessageDto } from '@/domain/alerts';
import type { Task } from '@/domain/types';
import { queryClient } from '@/lib/queryClient';

/*
 * The windows an alert opens. Each has its own tests, so they are stood in for
 * here: what this file holds is that an alert opens the right one, for the right
 * order as it is now, and that the alerts are checked again afterwards.
 */

vi.mock('@/features/tasks/components/ChangeStatusModal', () => ({
  ChangeStatusModal: ({ open, tasks, initial, onDone, onClose }: {
    open: boolean;
    tasks: Task[];
    initial?: { status?: string };
    onDone?: (r: unknown) => void;
    onClose: () => void;
  }) =>
    open && tasks.length > 0 ? (
      <div role="dialog" aria-label={`Change status of ${tasks[0].orderNo}`}>
        <span>{`starts on ${initial?.status}`}</span>
        <input aria-label="Typed" />
        <button onClick={() => { onDone?.({}); onClose(); }}>Save</button>
      </div>
    ) : null,
}));
vi.mock('@/features/tasks/components/DriverAssignPopover', () => ({
  DriverAssignPopover: ({ consignmentId, lockedReason }: { consignmentId?: string; lockedReason?: string | null }) => (
    <div role="dialog" aria-label="Assign">
      {`${consignmentId} ${lockedReason ? 'locked' : 'open'}`}
      <input aria-label="Typed" />
    </div>
  ),
}));
vi.mock('@/features/tasks/components/ViewTaskModal', () => ({
  ViewTaskModal: ({ task, initialTab }: { task: Task | null; initialTab?: string }) =>
    task ? <div role="dialog" aria-label={`Order ${task.orderNo}`}>{`tab ${initialTab ?? 'default'}`}</div> : null,
}));

const NOW = new Date().toISOString();
const party = { name: 'X', phone: null, email: null, line1: '1 Main St', city: 'Toronto', province: 'ON', postcode: null, lat: null, lng: null };
const detail = (id: string, status: string) => ({
  id,
  orderNo: `DRZ-${id}`,
  clientReference: null,
  client: { id: 'cl', name: 'Daraz', code: 'DRZ' },
  serviceLevel: null,
  driver: { id: 'd1', name: 'Ali' },
  status,
  priority: 'NORMAL',
  taskType: 'DELIVERY',
  generalNote: null,
  pickupAfter: NOW,
  pickupBefore: NOW,
  deliverAfter: null,
  deliverBefore: NOW,
  createdAt: NOW,
  receiver: party,
  sender: party,
  items: [],
  timeline: [],
});

const listed = (id: string, status: string) => ({
  id,
  orderNo: `DRZ-${id}`,
  status,
  clientName: 'Daraz',
  pickupAfter: NOW,
  pickupBefore: NOW,
  deliverBefore: NOW,
});
const signedOut: AlertDto = {
  id: 'a1',
  rule: 'DRIVER_SIGNED_OUT',
  severity: 'CRITICAL',
  status: 'OPEN',
  openedAt: NOW,
  notifiedAt: NOW,
  snoozedUntil: null,
  claimedBy: null,
  claimedAt: null,
  resolvedAt: null,
  resolution: null,
  resolutionNote: null,
  resolvedBy: null,
  lateMinutes: null,
  order: listed('o1', 'AT_PICKUP'),
  orders: [listed('o1', 'AT_PICKUP'), listed('o2', 'ASSIGNED')],
  driver: { id: 'd1', name: 'Ali', userId: 'u1', mobile: null },
  facts: { silenceSince: null, lastPositionAt: null, signedOutAt: NOW },
};

let open: AlertDto[] = [];
let messages: OrderMessageDto[] = [];
/** The status each order has on the server at this moment; one that is missing cannot be read. */
let statuses: Record<string, string> = {};
const checks = vi.fn();

let baseFetch: typeof fetch;
beforeEach(() => {
  queryClient.clear();
  open = [];
  messages = [];
  statuses = { o1: 'AT_PICKUP', o2: 'ASSIGNED' };
  checks.mockClear();
  baseFetch = globalThis.fetch;
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://x').pathname;
      if (path === '/api/alerts/check') {
        checks();
        return json({ data: { ran: true } });
      }
      if (path === '/api/alerts/updates') return json({ data: { completed: [], messages } });
      if (path === '/api/alerts') return json({ data: { open, resolvedToday: [] }, meta: null });
      const id = /^\/api\/consignments\/(\w+)$/.exec(path)?.[1];
      if (id && statuses[id]) return json(detail(id, statuses[id]));
      if (id) return json({ error: { code: 'INTERNAL', message: 'Could not read the order' } }, 500);
      return baseFetch(input, init);
    }),
  );
});
afterEach(() => vi.stubGlobal('fetch', baseFetch));

async function start() {
  render(
    <AppProviders>
      <TopNav />
    </AppProviders>,
  );
  await screen.findByRole('button', { name: /^Alerts/ });
  await waitFor(() => {
    expect(queryClient.getQueryState(['alerts'])?.status).toBe('success');
    expect(queryClient.getQueryState(['alert-updates'])?.status).toBe('success');
  });
}

async function popSignedOut(orders = signedOut.orders) {
  open = [{ ...signedOut, orders }];
  await act(() => queryClient.invalidateQueries({ queryKey: ['alerts'] }));
  const pop = await screen.findByRole('alert', { name: 'Driver signed out' });
  await userEvent.click(within(pop).getByRole('button', { name: 'Reassign' }));
  return pop;
}

describe('reassigning from "Driver signed out"', () => {
  it('opens Change status on the step a started order has now, then checks the alerts again', async () => {
    await start();
    // Read a moment ago and still in the cache; the parcel was signed for since.
    queryClient.setQueryData(['consignment', 'o1'], detail('o1', 'AT_PICKUP'));
    statuses.o1 = 'PICKED_UP';
    const pop = await popSignedOut();

    await userEvent.click(within(pop).getByRole('button', { name: 'Change status of DRZ-o1' }));
    const window = await screen.findByRole('dialog', { name: 'Change status of DRZ-o1' });
    expect(window).toHaveTextContent('starts on PICKED_UP');

    expect(checks).not.toHaveBeenCalled();
    await userEvent.click(within(window).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(checks).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when that order cannot be read', async () => {
    await start();
    statuses = {};
    const pop = await popSignedOut();
    await userEvent.click(within(pop).getByRole('button', { name: 'Change status of DRZ-o1' }));
    expect(await screen.findByText('Could not read the order')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the assign picker for an order that was not started', async () => {
    await start();
    const pop = await popSignedOut();
    await userEvent.click(within(pop).getByRole('button', { name: 'Assign DRZ-o2' }));
    expect(await screen.findByRole('dialog', { name: 'Assign' })).toHaveTextContent('o2 open');
  });

  // The alerts lie above the window, so the next order can be picked while it is open.
  it.each([
    ['Change status of', 'AT_PICKUP'],
    ['Assign', 'ASSIGNED'],
  ])('"%s" starts empty for another order, with nothing chosen for the first one', async (press, status) => {
    statuses = { o1: status, o3: status };
    await start();
    const pop = await popSignedOut([listed('o1', status), listed('o3', status)]);
    await userEvent.click(within(pop).getByRole('button', { name: `${press} DRZ-o1` }));
    await userEvent.type(await screen.findByLabelText('Typed'), 'for o1');

    await userEvent.click(within(pop).getByRole('button', { name: `${press} DRZ-o3` }));
    await waitFor(() => expect(screen.getByRole('dialog').outerHTML).toContain('o3'));
    expect(screen.getByLabelText('Typed')).toHaveValue('');
  });
});

describe('a driver’s message', () => {
  it('opens the order on its Chat tab', async () => {
    await start();
    messages = [
      { consignmentId: 'o1', orderNo: 'DRZ-o1', clientReference: null, driverName: 'Ali', unread: 1, lastMessageAt: NOW },
    ];
    await act(() => queryClient.invalidateQueries({ queryKey: ['alert-updates'] }));
    await userEvent.click(await screen.findByRole('button', { name: 'Open chat' }));
    expect(await screen.findByRole('dialog', { name: 'Order DRZ-o1' })).toHaveTextContent('tab chat');
    expect(screen.queryByText('New message from Ali')).toBeNull();
  });
});
