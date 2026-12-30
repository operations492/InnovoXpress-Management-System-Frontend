import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { TasksProvider } from '@/store/TasksProvider';
import { TasksPage } from '@/features/tasks/TasksPage';
import { api } from '@/lib/api';
import { tableCount } from '@/test/tableCount';

/* The tabs of the consignments page, and the bar over a selection. */

const row = (name: string, status: string, extra: object = {}) => ({
  id: name,
  orderNo: name,
  clientReference: null,
  client: { id: 'cl1', name: 'Daraz', code: 'DRZ' },
  driver: null,
  status,
  statusLabel: status,
  priority: 'NORMAL',
  taskType: 'DELIVERY',
  senderName: 'Daraz Depot',
  senderLine1: 'Warehouse 4',
  senderCity: 'Toronto',
  senderProvince: 'ON',
  senderLat: 43.6,
  senderLng: -79.6,
  receiverName: 'Receiver',
  receiverLine1: '1 King St',
  receiverCity: 'Toronto',
  receiverProvince: 'ON',
  receiverLat: 43.7,
  receiverLng: -79.4,
  pickupAfter: null,
  deliverBefore: null,
  generalNote: null,
  createdAt: '2026-08-15T09:00:00.000Z',
  itemCount: 1,
  totalQty: 1,
  ...extra,
});

const ORDERS = [
  row('FRESH', 'UNASSIGNED', { isNew: true }),
  row('RETURNED', 'UNASSIGNED', { isNew: false }),
  row('MOVING', 'AT_PICKUP', { isNew: false }),
  row('DONE', 'DELIVERED', { isNew: false }),
  row('MISSED', 'FAILED', { isNew: false }),
  row('CALLED-OFF', 'CANCELLED', { isNew: false }),
];

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, 'listConsignments').mockResolvedValue({
    data: ORDERS,
    meta: { total: ORDERS.length, page: 1, pageSize: 100, totalPages: 1 },
  } as never);
  vi.spyOn(api, 'reference').mockResolvedValue({
    clients: [],
    drivers: [],
    statuses: [],
    priorities: [],
    taskTypes: [],
    serviceLevels: [],
  } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] } as never);
});

async function openPage(url = '/tasks') {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <ToastProvider>
          <TasksProvider>
            <TasksPage />
          </TasksProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await vi.waitFor(() => expect(shown().length).toBeGreaterThan(0));
}

const shown = () => ORDERS.map((o) => o.orderNo).filter((n) => screen.queryByText(n));
const go = (tab: string) => userEvent.click(screen.getByRole('tab', { name: tab }));

describe('the tabs', () => {
  it('open on Active, and each shows its own orders', async () => {
    await openPage();
    expect(shown()).toEqual(['FRESH', 'RETURNED', 'MOVING']);
    await go('Completed');
    expect(shown()).toEqual(['DONE']);
    await go('Failed');
    expect(shown()).toEqual(['MISSED']);
    await go('New');
    expect(shown()).toEqual(['FRESH']);
    await go('Cancelled');
    expect(shown()).toEqual(['CALLED-OFF']);
    await go('Active');
    expect(shown()).toEqual(['FRESH', 'RETURNED', 'MOVING']);
  });

  it('open from a link, and an old link to a tab that is gone opens Active', async () => {
    await openPage('/tasks?tab=failed');
    expect(shown()).toEqual(['MISSED']);
  });

  it('open Active for an old link', async () => {
    await openPage('/tasks?tab=delivered');
    expect(shown()).toEqual(['FRESH', 'RETURNED', 'MOVING']);
  });

  it('keep a ticked status to the tabs that can hold it', async () => {
    await openPage('/tasks?status=AT_PICKUP');
    expect(shown()).toEqual(['MOVING']);
    await go('Completed');
    expect(shown()).toEqual(['DONE']);
    await go('Active');
    expect(shown()).toEqual(['MOVING']);
  });

  it('offer only their own statuses in the filter', async () => {
    await openPage();
    await userEvent.click(screen.getByRole('button', { name: /Active Tasks/ }));
    expect(screen.getByRole('checkbox', { name: 'At Pickup' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Delivered' })).toBeNull();
  });
});

describe('the bar over a selection', () => {
  it('has Change status and no Unassign', async () => {
    await openPage();
    const tr = screen.getByText('FRESH').closest('tr') as HTMLElement;
    await userEvent.click(within(tr).getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Change status' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign & route' })).toBeInTheDocument();
    // The status cells are buttons too, and read "Unassigned".
    expect(screen.queryByRole('button', { name: 'Unassign' })).toBeNull();
  });
});

describe('the filter row under the headers', () => {
  const box = (name: string) => screen.getByLabelText(`Filter ${name}`);

  it('narrows the tab by what a column says, several at a time', async () => {
    await openPage();
    await userEvent.type(box('Consignment No'), 're');
    expect(shown()).toEqual(['FRESH', 'RETURNED']);
    await userEvent.type(box('Consignment No'), 't');
    expect(shown()).toEqual(['RETURNED']);
    await userEvent.clear(box('Consignment No'));
    await userEvent.selectOptions(box('Status'), 'At Pickup');
    expect(shown()).toEqual(['MOVING']);
  });

  it('offers what the tab holds, and starts empty in the next tab', async () => {
    await openPage();
    const offered = () => within(box('Status')).getAllByRole('option').map((o) => o.textContent);
    expect(offered()).toEqual(['All', 'Unassigned', 'At Pickup']);
    await userEvent.selectOptions(box('Status'), 'At Pickup');
    // What can still be picked does not shrink with the pick itself.
    expect(offered()).toEqual(['All', 'Unassigned', 'At Pickup']);
    await go('Completed');
    expect(shown()).toEqual(['DONE']);
    expect(box('Status')).toHaveValue('');
    expect(offered()).toEqual(['All', 'Delivered']);
  });

  it('of a column that was hidden since no longer counts', async () => {
    await openPage();
    await userEvent.type(box('Consignment No'), 'fresh');
    expect(shown()).toEqual(['FRESH']);
    await userEvent.click(screen.getByTitle('Table settings'));
    const settings = within(await screen.findByRole('dialog', { name: 'Table Settings' }));
    await userEvent.click(settings.getAllByRole('checkbox')[0]!);
    await userEvent.click(settings.getByRole('button', { name: 'Done' }));
    expect(screen.queryByLabelText('Filter Consignment No')).not.toBeInTheDocument();
    expect(screen.getAllByLabelText('Select row')).toHaveLength(3);
  });
});

describe('the bar over the table', () => {
  it('is always there, and only switched off with nothing selected', async () => {
    await openPage();
    const actions = () =>
      ['Assign', 'Assign & route', 'Change status'].map((name) => screen.getByRole('button', { name }));
    for (const b of actions()) expect(b).toBeDisabled();
    await userEvent.click(screen.getAllByLabelText('Select row')[0]!);
    for (const b of actions()) expect(b).toBeEnabled();
    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();
    await userEvent.click(screen.getByTitle('Clear selection'));
    for (const b of actions()) expect(b).toBeDisabled();
    expect(screen.getByText(tableCount('3 tasks'))).toBeInTheDocument();
  });
});
