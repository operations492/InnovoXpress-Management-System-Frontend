import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { TasksProvider } from '@/store/TasksProvider';
import { TasksPage } from '@/features/tasks/TasksPage';
import { api } from '@/lib/api';
import { tableCount } from '@/test/tableCount';
import type { RouteDto } from '@/lib/api';

/*
 * Assign & route from the consignments table: the same window as on the map, and
 * then the map itself, because only there can the route be sent. What the window
 * does with the orders has its own tests (features/map/__tests__/CreateRouteModal).
 */

const row = (n: number, extra: object = {}) => ({
  id: `c${n}`,
  orderNo: `DRZ-20260815-000${n}`,
  clientReference: null,
  client: { id: 'cl1', name: 'Daraz', code: 'DRZ' },
  driver: null,
  status: 'UNASSIGNED',
  statusLabel: 'Unassigned',
  priority: 'NORMAL',
  taskType: 'DELIVERY',
  senderName: 'Daraz Depot',
  senderLine1: 'Warehouse 4',
  senderCity: 'Toronto',
  senderProvince: 'ON',
  senderLat: 43.6,
  senderLng: -79.6,
  receiverName: `Receiver ${n}`,
  receiverLine1: `${n} King St`,
  receiverCity: 'Toronto',
  receiverProvince: 'ON',
  receiverLat: 43.7 + n / 100,
  receiverLng: -79.4,
  pickupAfter: null,
  deliverBefore: null,
  generalNote: null,
  createdAt: `2026-08-15T09:0${n}:00.000Z`,
  itemCount: 1,
  totalQty: 1,
  ...extra,
});

function serveRows(rows: object[]) {
  vi.spyOn(api, 'listConsignments').mockResolvedValue({
    data: rows,
    meta: { total: rows.length, page: 1, pageSize: 100, totalPages: 1 },
  } as never);
}

const planned = { id: 'r2', routeNo: 2, routeDate: null, version: 1, stops: [], driver: { id: 'ali', name: 'Ali' } };

beforeEach(() => {
  vi.restoreAllMocks();
  serveRows([row(1), row(2), row(3)]);
  vi.spyOn(api, 'reference').mockResolvedValue({
    clients: [],
    drivers: [],
    statuses: [],
    priorities: [],
    taskTypes: [],
    serviceLevels: [],
  } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] } as never);
  vi.spyOn(api, 'mapDrivers').mockResolvedValue({
    data: [
      { id: 'ali', name: 'Ali', code: null, active: true, onShift: true, colorIndex: 0, assignedCount: 0, photoUrl: null },
    ],
  } as never);
  vi.spyOn(api, 'routesForDriver').mockResolvedValue({ routes: [], nextRouteNo: 2 });
});

function OnTheMap() {
  const { search } = useLocation();
  return <p>{`Map ${search}`}</p>;
}

async function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/tasks']}>
        <ToastProvider>
          <TasksProvider>
            <Routes>
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/map" element={<OnTheMap />} />
            </Routes>
          </TasksProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('DRZ-20260815-0001');
  return client;
}

const rowOf = (n: number) => screen.getByText(`DRZ-20260815-000${n}`).closest('tr') as HTMLElement;
const tick = (n: number) => userEvent.click(within(rowOf(n)).getByRole('checkbox'));
const openWindow = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Assign & route' }));
  return within(await screen.findByRole('dialog', { name: 'Assign & route' }));
};

describe('TasksPage: Assign & route', () => {
  it('plans the selected orders and opens the map on the new route', async () => {
    const plan = vi.spyOn(api, 'planRoute').mockResolvedValue(planned as unknown as RouteDto);
    await renderPage();
    await tick(1);
    await tick(3);
    // Nothing about routes is loaded for somebody who only reads the table.
    expect(api.mapDrivers).not.toHaveBeenCalled();

    const win = await openWindow();
    await userEvent.click(await win.findByRole('button', { name: /Ali/ }));
    const save = win.getByRole('button', { name: 'Assign & route' });
    await waitFor(() => expect(save).toBeEnabled());
    await userEvent.click(save);

    expect(await screen.findByText('Map ?tab=drivers&driver=ali&route=r2')).toBeInTheDocument();
    const [sent] = plan.mock.calls[0]!;
    expect({ ...sent, consignmentIds: [...sent.consignmentIds].sort() }).toMatchObject({
      driverId: 'ali',
      consignmentIds: ['c1', 'c3'],
      moveIds: [],
      start: { lat: 43.6, lng: -79.6 },
      meetDeadlines: true,
    });
  }, 20_000);

  it('keeps the selection when the window is closed', async () => {
    await renderPage();
    await tick(1);
    await tick(2);
    const win = await openWindow();
    await userEvent.click(win.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(tableCount('2 selected'))).toBeInTheDocument();
  });

  it('shows the orders as the list has them now, with who called off which one', async () => {
    const client = await renderPage();
    await tick(1);
    await tick(2);
    await tick(3);
    const win = await openWindow();
    expect(win.getByText('3 unassigned')).toBeInTheDocument();

    serveRows([
      row(1, { driver: { id: 'bilal', name: 'Bilal' }, status: 'ASSIGNED', statusLabel: 'Assigned' }),
      row(3, { status: 'CANCELLED', statusLabel: 'Cancelled' }),
    ]);
    await act(() => client.invalidateQueries({ queryKey: ['consignments'] }));

    expect(await win.findByText('1 with Bilal')).toBeInTheDocument();
    // An order that left the list stays in the window as it was.
    expect(win.getByText('1 unassigned')).toBeInTheDocument();
    expect(win.getByRole('list', { name: '1 cannot be included' })).toHaveTextContent('DRZ-20260815-0003: Marked Cancelled');
  });

  it('says so when a selected order is no longer in the list', async () => {
    const client = await renderPage();
    await tick(1);
    await tick(2);
    serveRows([row(1), row(3)]);
    await act(() => client.invalidateQueries({ queryKey: ['consignments'] }));
    await waitFor(() => expect(screen.queryByText('DRZ-20260815-0002')).not.toBeInTheDocument());

    const win = await openWindow();
    expect(win.getByText('1 unassigned')).toBeInTheDocument();
    expect(screen.getByText('1 selected order is no longer in the list and left out')).toBeInTheDocument();
  });
});
