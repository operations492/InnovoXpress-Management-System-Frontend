import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/Toast';
import { TasksProvider } from '@/store/TasksProvider';
import { TasksPage } from '@/features/tasks/TasksPage';
import { ApiError, api } from '@/lib/api';
import { PHONE_QUERY } from '@/lib/useMediaQuery';
import { tableCount } from '@/test/tableCount';

/**
 * The orders table with more orders than fit on one screen: its pages, Select all
 * over every page, and Load more. The server holds `rows`, newest first.
 */

// jsdom needs about a second to draw 100 rows, and more on a busy computer.
vi.setConfig({ testTimeout: 120_000 });

type Row = ReturnType<typeof row>;
let rows: Row[];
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
/** Newest first, so number 1 is the newest. */
const orders = (count: number) => Array.from({ length: count }, (_, i) => row(i + 1));

type Params = { page?: number; pageSize?: number };
const list = vi.fn(async (p: Params) => {
  const size = p.pageSize ?? 20;
  const page = p.page ?? 1;
  return {
    data: rows.slice((page - 1) * size, page * size),
    meta: { total: rows.length, page, pageSize: size, totalPages: Math.ceil(rows.length / size) },
  };
});
const pagesAsked = () => list.mock.calls.map(([p]) => p.page);

beforeEach(() => {
  list.mockClear();
  vi.spyOn(api, 'listConsignments').mockImplementation(list as never);
  vi.spyOn(api, 'reference').mockResolvedValue({ clients: [], drivers: [], serviceLevels: [] } as never);
  vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [] } as never);
});

let goTo: (to: string) => void;
function Navigator() {
  goTo = useNavigate();
  return null;
}

let shown = true;
function page(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/tasks']}>
        <Navigator />
        <ToastProvider>
          <TasksProvider>{shown && <TasksPage />}</TasksProvider>
        </ToastProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderPage() {
  shown = true;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const view = render(page(client));
  return {
    client,
    show: (on: boolean) => {
      shown = on;
      view.rerender(page(client));
    },
  };
}

// Not by role: jsdom needs seconds for that with 100 rows on screen.
const button = (name: string) => screen.queryByText(name, { selector: 'button' });
const click = (name: string) => fireEvent.click(button(name)!);
const selectAll = () => screen.getByLabelText('Select all rows');
const onScreen = () => screen.getAllByLabelText('Select row').length;
const boxOf = (n: number) => within(screen.getByText(no(n)).closest('tr')!).getByLabelText('Select row');

describe('the pages of the orders table', () => {
  it('shows 100 rows at a time', async () => {
    rows = orders(250);
    renderPage();
    await screen.findByText(no(1));
    expect(list).toHaveBeenCalledWith({ page: 1, pageSize: 500, sort: 'createdAt', order: 'desc' });
    expect(onScreen()).toBe(100);
    expect(screen.getByText('1 / 3')).toBeInTheDocument();
    expect(button('Previous')).toBeDisabled();
    // Everything the server has is here, so there is nothing more to load.
    expect(button('Load more')).not.toBeInTheDocument();

    click('Next');
    expect(screen.getByText(no(101))).toBeInTheDocument();
    expect(screen.queryByText(no(1))).not.toBeInTheDocument();
    click('Next');
    expect(onScreen()).toBe(50);
    expect(button('Next')).toBeDisabled();
    // The count is of every order, not of the page.
    expect(screen.getByText(tableCount('250 tasks'))).toBeInTheDocument();
  });

  it('has no pager when everything fits', async () => {
    rows = orders(3);
    renderPage();
    await screen.findByText(no(1));
    expect(button('Next')).not.toBeInTheDocument();
    expect(button('Load more')).not.toBeInTheDocument();
  });

  it('Select all takes every page, and the box in the header knows it', async () => {
    rows = orders(250);
    renderPage();
    await screen.findByText(no(1));
    fireEvent.click(selectAll());
    expect(screen.getByText(tableCount('250 selected'))).toBeInTheDocument();
    expect(selectAll()).toHaveAttribute('aria-checked', 'true');

    click('Next');
    expect(boxOf(101)).toBeChecked();
    fireEvent.click(boxOf(101));
    click('Previous');
    // Every row on this page is ticked, but not every row.
    expect(screen.getByText(tableCount('249 selected'))).toBeInTheDocument();
    expect(selectAll()).toHaveAttribute('aria-checked', 'mixed');

    fireEvent.click(selectAll());
    expect(screen.getByText(tableCount('250 selected'))).toBeInTheDocument();
    fireEvent.click(selectAll());
    expect(screen.queryByText(/selected$/)).not.toBeInTheDocument();
  });

  it('a filter goes back to page 1, and Select all then takes only what matches', async () => {
    rows = orders(250);
    renderPage();
    await screen.findByText(no(1));
    click('Next');
    click('Next');
    expect(screen.getByText('3 / 3')).toBeInTheDocument();
    // Matches all of them.
    act(() => goTo('/tasks?q=Receiver'));
    expect(await screen.findByText('1 / 3')).toBeInTheDocument();
    expect(screen.getByText(no(1))).toBeInTheDocument();

    // Matches 0100 to 0199.
    act(() => goTo('/tasks?q=0815-01'));
    expect(await screen.findByText(tableCount('100 tasks'))).toBeInTheDocument();
    fireEvent.click(selectAll());
    expect(screen.getByText(tableCount('100 selected'))).toBeInTheDocument();
  });

  it('on a phone the page is as it was: a title, cards, and Edit opens the first order on screen', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === PHONE_QUERY,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    rows = orders(150);
    const detail = vi.spyOn(api, 'getConsignment').mockRejectedValue(new ApiError(404, 'X', 'no'));
    renderPage();
    await screen.findByText(no(1));
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.getByText('150 Tasks')).toBeInTheDocument();
    expect(button('Change status')).not.toBeInTheDocument();
    click('Next');
    fireEvent.click(screen.getByTitle('Edit'));
    await waitFor(() => expect(detail).toHaveBeenCalledWith('c101'));
    vi.unstubAllGlobals();
  });

  it('says that it is loading, not that there are no orders', async () => {
    rows = [];
    renderPage();
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    expect(await screen.findByText('No tasks found')).toBeInTheDocument();
  });
});

describe('Load more', () => {
  it('reads both pages again and shows a row that moved between them once', async () => {
    rows = orders(600);
    renderPage();
    await screen.findByText(no(1));
    expect(screen.getByText('Newest 500 of 600 orders loaded')).toBeInTheDocument();
    expect(screen.getByText('1 / 5')).toBeInTheDocument();

    // An order logged after page 1 was read pushes the last row of page 1 onto page 2.
    list.mockClear();
    const read = list.getMockImplementation()!;
    list.mockImplementationOnce(async (p) => {
      const answer = await read(p);
      rows = [row(9999), ...rows];
      return answer;
    });
    click('Load more');
    expect(await screen.findByText('1 / 6')).toBeInTheDocument();
    expect(pagesAsked()).toEqual([1, 2]);
    expect(list.mock.calls.every(([p]) => p.pageSize === 500)).toBe(true);
    expect(screen.getByText(tableCount('600 tasks'))).toBeInTheDocument();
    expect(button('Load more')).not.toBeInTheDocument();
  });

  it('is offered above the table, beside the count and in the bar for a selection', async () => {
    rows = orders(600);
    renderPage();
    const first = await screen.findByText(no(1));
    const above = (text: string) =>
      Boolean(screen.getByText(text).compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING);
    // Search and Select all work on what is loaded, so that has to be seen before they are used.
    expect(above('Newest 500 of 600 orders loaded')).toBe(true);
    expect(above('Load more')).toBe(true);

    fireEvent.click(selectAll());
    expect(screen.getByText(tableCount('500 selected'))).toBeInTheDocument();
    expect(above('Newest 500 of 600 orders loaded')).toBe(true);
    click('Load more');
    await waitFor(() => expect(button('Load more')).not.toBeInTheDocument());
    expect(screen.getByText(tableCount('500 selected'))).toBeInTheDocument();
  });

  it('keeps the rows and says so when it fails, and tries the same page again', async () => {
    rows = orders(600);
    renderPage();
    await screen.findByText(no(1));
    list.mockRejectedValueOnce(new ApiError(500, 'INTERNAL', 'down'));
    click('Load more');
    expect(await screen.findByText('Could not load more. Try again.')).toBeInTheDocument();
    expect(onScreen()).toBe(100);
    expect(screen.getByText(tableCount('500 tasks'))).toBeInTheDocument();

    list.mockClear();
    click('Load more');
    expect(await screen.findByText(tableCount('600 tasks'))).toBeInTheDocument();
    expect(pagesAsked()).toEqual([1, 2]);
    expect(screen.queryByText(/Could not load more/)).not.toBeInTheDocument();
  });

  it('a later refresh reads everything that was loaded', async () => {
    rows = orders(600);
    const { client } = renderPage();
    await screen.findByText(no(1));
    click('Load more');
    await screen.findByText(tableCount('600 tasks'));
    list.mockClear();
    await act(() => client.invalidateQueries({ queryKey: ['consignments'], exact: true }));
    expect(pagesAsked()).toEqual([1, 2]);
    expect(screen.getByText(tableCount('600 tasks'))).toBeInTheDocument();
  });
});

describe('many selected orders', () => {
  it('600 are assigned in two requests, and only the refused one is named', async () => {
    rows = orders(600);
    const driver = { id: 'd1', name: 'Hamza', code: 'D-1', active: true, onShift: true, activeLoad: 0 };
    vi.spyOn(api, 'listDrivers').mockResolvedValue({ data: [driver] } as never);
    const send = vi.spyOn(api, 'assignBulk').mockImplementation(async (ids, driverId) => {
      const failed = ids
        .filter((id) => id === 'c501')
        .map((id) => ({ id, orderNo: no(501), clientReference: 'PO-501', code: 'CONFLICT', message: 'already started' }));
      const assigned = ids.filter((id) => id !== 'c501');
      return { driverId, assigned, failed, counts: { requested: ids.length, assigned: assigned.length, failed: failed.length } };
    });
    renderPage();
    await screen.findByText(no(1));
    click('Load more');
    await screen.findByText(tableCount('600 tasks'));
    fireEvent.click(selectAll());
    expect(screen.getByText(tableCount('600 selected'))).toBeInTheDocument();

    click('Assign');
    const picker = within(await screen.findByRole('dialog', { name: 'Assign Driver' }));
    expect(picker.getByText('600 tasks')).toBeInTheDocument();
    fireEvent.click(await picker.findByText('Hamza'));
    fireEvent.click(picker.getByText('Assign', { selector: 'button' }));

    expect(await screen.findByText('599 of 600 assigned. Not assigned: PO-501 (already started)')).toBeInTheDocument();
    expect(send.mock.calls.map(([ids]) => ids.length)).toEqual([500, 100]);
    expect(new Set(send.mock.calls.flatMap(([ids]) => ids)).size).toBe(600);
  });
});

describe('away from the page', () => {
  it('a change reads nothing; coming back shows the last list at once and then the new one', async () => {
    rows = orders(600);
    const { client, show } = renderPage();
    await screen.findByText(no(1));
    click('Load more');
    await screen.findByText(tableCount('600 tasks'));
    show(false);
    list.mockClear();

    rows = [row(9999), ...rows];
    await act(() => client.invalidateQueries({ queryKey: ['consignments'], exact: true }));
    expect(list).not.toHaveBeenCalled();

    show(true);
    expect(screen.getByText(tableCount('600 tasks'))).toBeInTheDocument();
    expect(await screen.findByText(tableCount('601 tasks'))).toBeInTheDocument();
    expect(pagesAsked()).toEqual([1, 2]);
  });
});
