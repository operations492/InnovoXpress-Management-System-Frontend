import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import type { NavigateFunction } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { BOARD_LIST_KEY, CONSIGNMENTS_KEY, TasksProvider } from '@/store/TasksProvider';
import { TasksPage } from '@/features/tasks/TasksPage';
import { clearChatUnread } from '@/features/tasks/hooks/useTasks';
import { ApiError, api } from '@/lib/api';
import { PHONE_QUERY } from '@/lib/useMediaQuery';
import { boardLink } from '@/domain/orderBoard';
import { makeTask } from '@/test/factory';
import { tableCount } from '@/test/tableCount';
import type { Task } from '@/domain/types';

/* The orders page opened from a number on the dashboard. The server holds one list per board. */

// jsdom needs about a second to draw 100 rows, and more on a busy computer.
vi.setConfig({ testTimeout: 120_000 });

vi.mock('@/features/quotes/QuickQuoteModal', () => ({
  QuickQuoteModal: ({ open, initialQuoteId }: { open: boolean; initialQuoteId: string | null }) =>
    open && <p>Quote window {initialQuoteId}</p>,
}));

let create: (() => Promise<Task | null>) | undefined;
vi.mock('../components/NewConsignmentCard', () => ({
  NewConsignmentCard: (props: { open: boolean; onCreate: () => Promise<Task | null> }) => {
    create = props.onCreate;
    return props.open && <p>New order window</p>;
  },
}));
vi.mock('../hooks/useTaskActions', async (original) => {
  const { useTaskActions } = await original<typeof import('../hooks/useTaskActions')>();
  return {
    useTaskActions: () => ({ ...useTaskActions(), create: async () => makeTask({ id: 'new', status: 'UNASSIGNED' }) }),
  };
});

const no = (n: number) => `DRZ-20260815-${String(n).padStart(4, '0')}`;
const row = (n: number, extra: object = {}) => ({
  id: `c${n}`,
  orderNo: no(n),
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
  createdAt: '2026-08-15T09:00:00.000Z',
  itemCount: 1,
  totalQty: 1,
  ...extra,
});
const orders = (from: number, count: number) => Array.from({ length: count }, (_, i) => row(from + i));

/** What each list holds; `all` is the normal one. */
let held: Record<string, ReturnType<typeof row>[]>;
const list = vi.fn(async (p: { board?: string; page: number; pageSize: number }) => {
  const rows = held[p.board ?? 'all'] ?? [];
  return {
    data: rows.slice((p.page - 1) * p.pageSize, p.page * p.pageSize),
    meta: { total: rows.length, page: p.page, pageSize: p.pageSize, totalPages: Math.ceil(rows.length / p.pageSize) },
  };
});
const asked = () => list.mock.calls.map(([p]) => [p.board ?? 'all', p.page]);

const PAGE_1 = { page: 1, pageSize: 500, sort: 'createdAt', order: 'desc' };

beforeEach(() => {
  list.mockClear();
  held = { all: orders(1, 3), overdue: orders(1, 2), 'due-today': orders(2, 1) };
  vi.spyOn(api, 'listConsignments').mockImplementation(list as never);
  vi.spyOn(api, 'reference').mockResolvedValue({ clients: [], drivers: [], serviceLevels: [] } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] } as never);
});

let goTo: NavigateFunction;
let at: ReturnType<typeof useLocation>;
function Navigator() {
  goTo = useNavigate();
  at = useLocation();
  return null;
}

function openPage(url: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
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
  return client;
}

const button = (name: string) => screen.queryByText(name, { selector: 'button' });
const remove = (label: string) => screen.getByLabelText(`Remove filter ${label}`);
const chip = () => screen.queryByLabelText(/^Remove filter/);
const tick = (n: number) =>
  fireEvent.click(within(screen.getByText(no(n)).closest('tr')!).getByLabelText('Select row'));
// Radix switches tabs on mouse down.
const goTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });

describe('what is asked of the server', () => {
  it('is the board with its customer, driver and status, and nothing else is read', async () => {
    openPage(
      boardLink({ board: 'overdue', clientId: 'cl1', driverId: 'd1', status: 'UNASSIGNED', who: 'Daraz' }),
    );
    await screen.findByText(no(1));
    expect(list.mock.calls).toStrictEqual([
      [{ board: 'overdue', clientId: 'cl1', driverId: 'd1', status: 'UNASSIGNED', ...PAGE_1 }],
    ]);
    expect(screen.getByText(tableCount('2 tasks'))).toBeInTheDocument();
  });

  it('is as before on the normal page, also for a board nobody knows', async () => {
    openPage('/tasks?board=nonsense&client=cl1');
    await screen.findByText(no(3));
    expect(list.mock.calls).toStrictEqual([[PAGE_1]]);
    expect(chip()).toBeNull();
  });
});

describe('an order that leaves the board', () => {
  it('is no longer ticked, so a bulk action cannot reach what nobody sees', async () => {
    const client = openPage(boardLink({ board: 'overdue' }));
    await screen.findByText(no(1));
    tick(1);
    tick(2);
    expect(screen.getByText(tableCount('2 selected'))).toBeInTheDocument();

    held.overdue = orders(2, 1);
    await act(() => client.invalidateQueries({ queryKey: BOARD_LIST_KEY }));
    await waitFor(() => expect(screen.queryByText(no(1))).toBeNull());
    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();
  });
});

describe('the chip', () => {
  it('names the list, and removing it opens the normal one and keeps the other filters', async () => {
    openPage(`${boardLink({ board: 'due-today', clientId: 'cl1', who: 'Daraz' })}&q=Receiver`);
    await screen.findByText(no(2));
    expect(screen.getByText('Daraz · Due today')).toBeInTheDocument();
    expect(screen.queryByText(no(1))).toBeNull();

    fireEvent.click(remove('Daraz · Due today'));
    expect(await screen.findByText(no(1))).toBeInTheDocument();
    expect(chip()).toBeNull();
    expect(at.search).toBe('?q=Receiver');
    expect(asked()).toEqual([['due-today', 1], ['all', 1]]);
  });

  it('is there on a phone too', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    openPage(boardLink({ board: 'overdue' }));
    await screen.findByText(no(1));
    expect(screen.getByText('Overdue')).toBeInTheDocument();
    expect(remove('Overdue')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  it('goes when another tab is chosen, but not when the list is searched', async () => {
    openPage(boardLink({ board: 'overdue', clientId: 'cl1', driverId: 'd1', status: 'UNASSIGNED', who: 'Daraz' }));
    await screen.findByText(no(1));
    fireEvent.change(screen.getByPlaceholderText('Search in table'), { target: { value: 'Receiver 2' } });
    await waitFor(() => expect(screen.queryByText(no(1))).toBeNull());
    expect(remove('Daraz · Overdue')).toBeInTheDocument();
    expect(asked()).toEqual([['overdue', 1]]);

    goTab('Completed');
    await waitFor(() => expect(chip()).toBeNull());
    expect(at.search).toBe('?q=Receiver+2&tab=completed');
    await waitFor(() => expect(asked()).toEqual([['overdue', 1], ['all', 1]]));
  });
});

describe('another list starts afresh', () => {
  it('with nothing ticked and no column filter', async () => {
    openPage('/tasks');
    await screen.findByText(no(3));
    tick(2);
    expect(screen.getByText(tableCount('1 selected'))).toBeInTheDocument();

    // The ticked order is in this list too.
    act(() => void goTo(boardLink({ board: 'overdue' })));
    await screen.findByText(no(1));
    expect(screen.getByText(tableCount('2 tasks'))).toBeInTheDocument();
    tick(2);
    fireEvent.change(screen.getByLabelText('Filter Consignment No'), { target: { value: '0002' } });
    expect(screen.queryByText(no(1))).toBeNull();

    act(() => void goTo(boardLink({ board: 'due-today' })));
    await screen.findByText('Due today');
    await screen.findByText(no(2));
    expect(screen.queryByText(tableCount('1 selected'))).toBeNull();
    expect(screen.getByLabelText('Filter Consignment No')).toHaveValue('');

    tick(2);
    fireEvent.click(remove('Due today'));
    await screen.findByText(no(3));
    expect(screen.getByText(tableCount('3 tasks'))).toBeInTheDocument();
  });

  it('and does not open again what the last one was sent to open', async () => {
    const detail = vi.spyOn(api, 'getConsignment').mockRejectedValue(new ApiError(404, 'X', 'no'));
    openPage('/tasks');
    await screen.findByText(no(3));
    act(() => void goTo(boardLink({ board: 'overdue' }), { state: { editTaskId: 'c1', quickQuoteId: 'q1' } }));
    expect(await screen.findByText('Quote window q1')).toBeInTheDocument();
    await waitFor(() => expect(detail).toHaveBeenCalledWith('c1'));
    expect(at.state).toBeNull();
    expect(at.search).toBe('?board=overdue');

    fireEvent.click(remove('Overdue'));
    await screen.findByText(no(3));
    expect(screen.queryByText(/Quote window/)).toBeNull();
    expect(detail).toHaveBeenCalledTimes(1);
  });

  it('but a new order does not leave the board, whose window may have a quote to save', async () => {
    held['delivered-today'] = [row(1, { status: 'DELIVERED', statusLabel: 'Delivered' })];
    openPage(boardLink({ board: 'delivered-today' }));
    await screen.findByText(no(1));
    fireEvent.click(button('New consignment')!);
    await act(async () => void (await create!()));
    expect(screen.getByText('New order window')).toBeInTheDocument();
    expect(at.search).toBe('?tab=completed&board=delivered-today');

    // As before without one.
    act(() => void goTo('/tasks?tab=completed'));
    await waitFor(() => expect(chip()).toBeNull());
    await act(async () => void (await create!()));
    await waitFor(() => expect(at.search).toBe(''));
  });
});

describe('a list with more orders than one request', () => {
  it('is loaded further with the same filter, and the normal list knows nothing of it', async () => {
    held = { all: orders(1, 600), overdue: orders(1, 600) };
    openPage(boardLink({ board: 'overdue', clientId: 'cl1' }));
    await screen.findByText(no(1));
    expect(screen.getByText('Newest 500 of 600 orders loaded')).toBeInTheDocument();
    list.mockClear();
    fireEvent.click(button('Load more')!);
    expect(await screen.findByText(tableCount('600 tasks'))).toBeInTheDocument();
    expect(asked()).toEqual([['overdue', 1], ['overdue', 2]]);
    expect(list.mock.calls.every(([p]) => (p as { clientId?: string }).clientId === 'cl1')).toBe(true);
    expect(button('Load more')).toBeNull();

    list.mockClear();
    fireEvent.click(remove('Overdue'));
    expect(await screen.findByText('Newest 500 of 600 orders loaded')).toBeInTheDocument();
    expect(asked()).toEqual([['all', 1]]);
  });
});

describe('a list that cannot be loaded', () => {
  it('says so and is tried again', async () => {
    list.mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'down'));
    openPage(boardLink({ board: 'overdue' }));
    expect(await screen.findByText('Could not load these orders')).toBeInTheDocument();
    expect(screen.queryByText('No tasks found')).toBeNull();
    fireEvent.click(button('Try again')!);
    expect(await screen.findByText(no(1))).toBeInTheDocument();
    expect(screen.queryByText('Could not load these orders')).toBeNull();
  });

  it('is as before on the normal page', async () => {
    list.mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'down'));
    openPage('/tasks');
    expect(await screen.findByText('No tasks found')).toBeInTheDocument();
    expect(screen.queryByText('Could not load these orders')).toBeNull();
  });
});

describe('what refreshes the orders', () => {
  it('Change status reads the open board again', async () => {
    openPage(boardLink({ board: 'overdue' }));
    await screen.findByText(no(1));
    tick(1);
    list.mockClear();
    fireEvent.click(button('Change status')!);
    await screen.findByRole('dialog');
    await waitFor(() => expect(asked()).toEqual([['overdue', 1]]));
  });

  it('a read chat leaves every list, and each one stays as stale as it was', async () => {
    const qc = new QueryClient();
    const overdue = [...BOARD_LIST_KEY, { board: 'overdue' }];
    const dueToday = [...BOARD_LIST_KEY, { board: 'due-today', clientId: 'cl1' }];
    const keys = [CONSIGNMENTS_KEY, overdue, dueToday];
    for (const key of keys) {
      qc.setQueryData(key, { tasks: [makeTask({ id: 'c1', chatUnread: 2 }), makeTask({ id: 'c2', chatUnread: 1 })], total: 2, pages: 1 });
    }
    await qc.invalidateQueries({ queryKey: overdue, exact: true });

    clearChatUnread(qc, 'c1');
    for (const key of keys) {
      expect(qc.getQueryData<{ tasks: Task[] }>(key)!.tasks.map((t) => t.chatUnread)).toEqual([0, 1]);
    }
    expect(keys.map((key) => qc.getQueryState(key)!.isInvalidated)).toEqual([false, true, false]);
  });
});
