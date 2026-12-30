import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { TasksProvider } from '@/store/TasksProvider';
import { TasksPage } from '@/features/tasks/TasksPage';
import { api } from '@/lib/api';
import { tableCount } from '@/test/tableCount';
import type { OverrideResultDto } from '@/lib/api';
import type { Task } from '@/domain/types';
import { makeTask } from '@/test/factory';
import type { ChangeStatusModalProps } from '../components/ChangeStatusModal';

/**
 * Which orders the page hands to the Change status window, and what happens to
 * the selection afterwards. The window has its own tests, so it only records its
 * props here, except in the last test, which goes through the real one.
 */
let win: ChangeStatusModalProps;
let showRealWindow = false;
vi.mock('../components/ChangeStatusModal', async (original) => {
  const { ChangeStatusModal: Real } = await original<typeof import('../components/ChangeStatusModal')>();
  return {
    ChangeStatusModal: (props: ChangeStatusModalProps) => {
      win = props;
      return showRealWindow ? <Real {...props} /> : null;
    },
  };
});

/** An order opened in the card from Search, an alert or a link: not in the loaded list. */
const elsewhere = makeTask({ id: 'x9', status: 'DELIVERED' });
vi.mock('../hooks/useTasks', async (original) => ({
  ...(await original<typeof import('../hooks/useTasks')>()),
  useTask: (id: string | null) => (id === 'x9' ? elsewhere : null),
}));
vi.mock('../components/TaskCardModal', () => ({
  TaskCardModal: ({ task, onChangeStatus }: { task: Task | null; onChangeStatus: (id: string) => void }) =>
    task && <button onClick={() => onChangeStatus(task.id)}>From the card</button>,
}));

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
  receiverName: `Receiver ${n}`,
  receiverLine1: `${n} King St`,
  receiverCity: 'Toronto',
  receiverProvince: 'ON',
  pickupAfter: null,
  deliverBefore: null,
  generalNote: null,
  createdAt: `2026-08-15T09:0${n}:00.000Z`,
  itemCount: 1,
  totalQty: 1,
  ...extra,
});

const result = (failed: string[]): OverrideResultDto => ({
  status: 'CANCELLED',
  updated: [],
  skipped: [],
  failed: failed.map((id) => ({ id, orderNo: null, code: 'DRIVER_REQUIRED', message: 'Pick a driver for this order' })),
  counts: { requested: 0, updated: 0, skipped: 0, failed: failed.length },
});

function serveRows(rows: object[]) {
  vi.spyOn(api, 'listConsignments').mockResolvedValue({
    data: rows,
    meta: { total: rows.length, page: 1, pageSize: 100, totalPages: 1 },
  } as never);
}

beforeEach(() => {
  showRealWindow = false;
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
});

let goTo: (to: string, options?: { state: unknown }) => void;
function Navigator() {
  goTo = useNavigate();
  return null;
}

async function renderPage(url = '/tasks') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[url]}>
        <Navigator />
        <ToastProvider>
          <TasksProvider>
            <TasksPage />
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
const openedWith = () => win.tasks.map((t) => t.id).sort();

describe('TasksPage: Change status', () => {
  it('opens for every selected order from the bulk bar', async () => {
    await renderPage();
    await tick(1);
    await tick(3);
    expect(win.open).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    expect(win.open).toBe(true);
    expect(openedWith()).toEqual(['c1', 'c3']);
    // The other bulk actions stay where they were.
    const bar = screen.getByRole('button', { name: 'Change status' }).parentElement as HTMLElement;
    expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'Assign',
      'Assign & route',
      'Change status',
    ]);
    expect(screen.getByText(tableCount('2 selected'))).toBeInTheDocument();
  });

  it('keeps a selected order that a filter has hidden since', async () => {
    await renderPage();
    await tick(1);
    await tick(2);
    // The filters live in the URL.
    act(() => goTo('/tasks?q=0001'));
    await waitFor(() => expect(screen.queryByText('DRZ-20260815-0002')).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));
    expect(openedWith()).toEqual(['c1', 'c2']);
  });

  it('leaves only the failed orders selected', async () => {
    await renderPage();
    await tick(1);
    await tick(2);
    await tick(3);
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    act(() => win.onDone?.(result(['c2'])));

    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();
    expect(within(rowOf(2)).getByRole('checkbox')).toBeChecked();
    expect(within(rowOf(1)).getByRole('checkbox')).not.toBeChecked();
    // The window stays open on every order it was opened for; it closes itself.
    expect(win.open).toBe(true);
    expect(openedWith()).toEqual(['c1', 'c2', 'c3']);
  });

  it('clears the selection when every order went through, and keeps it on Cancel', async () => {
    await renderPage();
    await tick(1);
    await tick(2);
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    act(() => win.onClose());
    expect(win.open).toBe(false);
    expect(screen.getByText(tableCount('2 selected'))).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));
    act(() => win.onDone?.(result([])));
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
  });

  it('opens for the one order of a row and leaves the selection alone', async () => {
    await renderPage();
    await tick(1);

    await userEvent.click(within(rowOf(2)).getByText('Unassigned'));
    expect(win.open).toBe(true);
    expect(openedWith()).toEqual(['c2']);

    act(() => win.onDone?.(result(['c2'])));
    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();
    expect(within(rowOf(1)).getByRole('checkbox')).toBeChecked();
  });

  it('opens from the card for an order the list does not hold', async () => {
    await renderPage();
    act(() => goTo('/tasks', { state: { editTaskId: 'x9' } }));

    await userEvent.click(await screen.findByRole('button', { name: 'From the card' }));

    expect(win.open).toBe(true);
    expect(openedWith()).toEqual(['x9']);
    expect(screen.queryByRole('button', { name: 'From the card' })).not.toBeInTheDocument();
  });

  it('shows the order as it is now, and does not lose one that left the list', async () => {
    const client = await renderPage();
    await tick(1);
    await tick(2);
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    serveRows([row(1, { status: 'FAILED', statusLabel: 'Failed' }), row(3)]);
    await act(() => client.invalidateQueries({ queryKey: ['consignments'] }));

    await waitFor(() => expect(win.tasks.find((t) => t.id === 'c1')?.status).toBe('FAILED'));
    expect(openedWith()).toEqual(['c1', 'c2']);
  });

  it('reads the orders again when it opens: an admin may just have put one on an invoice', async () => {
    showRealWindow = true;
    serveRows([row(1, { status: 'DELIVERED', statusLabel: 'Delivered' })]);
    await renderPage('/tasks?tab=completed');
    await tick(1);
    serveRows([row(1, { status: 'DELIVERED', statusLabel: 'Delivered', invoiceNumber: '1000' })]);
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    await userEvent.click(await screen.findByRole('radio', { name: 'Failed' }));
    expect(await screen.findByText('On invoice 1000: the invoice will not change.')).toBeInTheDocument();
  });

  it('says so when a selected order is no longer in the list', async () => {
    const client = await renderPage();
    await tick(1);
    await tick(2);

    serveRows([row(1), row(3)]);
    await act(() => client.invalidateQueries({ queryKey: ['consignments'] }));
    await waitFor(() => expect(screen.queryByText('DRZ-20260815-0002')).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));

    expect(openedWith()).toEqual(['c1']);
    expect(await screen.findByText('1 selected order is no longer in the list and left out')).toBeInTheDocument();
  });

  it('changes the selection in one go and leaves the refused order to try again', async () => {
    showRealWindow = true;
    const override = vi.spyOn(api, 'overrideStatus').mockResolvedValue({
      status: 'CANCELLED',
      updated: ['c1', 'c3'],
      skipped: [],
      failed: [{ id: 'c2', orderNo: 'DRZ-20260815-0002', code: 'INTERNAL', message: 'Something went wrong' }],
      counts: { requested: 3, updated: 2, skipped: 0, failed: 1 },
    });
    await renderPage();
    await tick(1);
    await tick(2);
    await tick(3);

    await userEvent.click(screen.getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: 'Cancelled' }));
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Customer closed for the day');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change 3 orders to Cancelled' }));

    expect(await within(dialog).findByText(/Something went wrong/)).toBeInTheDocument();
    expect(override).toHaveBeenCalledTimes(1);
    const [sent] = override.mock.calls[0]!;
    expect({ ...sent, consignmentIds: [...sent.consignmentIds].sort() }).toEqual({
      consignmentIds: ['c1', 'c2', 'c3'],
      status: 'CANCELLED',
      reason: 'Customer closed for the day',
    });

    await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();
    expect(within(rowOf(2)).getByRole('checkbox')).toBeChecked();
  }, 20_000);
});

describe('TasksPage: No proof', () => {
  it('marks a Delivered row without a delivery proof, and only that', async () => {
    const delivered = { status: 'DELIVERED', statusLabel: 'Delivered' };
    serveRows([
      row(1, { ...delivered, proofLegs: ['PICKUP'] }),
      row(2, { ...delivered, proofLegs: ['PICKUP', 'DELIVERY'] }),
      row(3, { proofLegs: [] }),
      row(4, delivered),
    ]);
    await renderPage('/tasks?tab=completed');

    expect(within(rowOf(1)).getByRole('img', { name: /^No proof/ })).toBeInTheDocument();
    expect(screen.getAllByRole('img', { name: /^No proof/ })).toHaveLength(1);
  });
});
