import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { DashboardDto, DashboardUnassignedOrder } from '@/lib/api';
import { setBusinessTimeZone } from '@/domain/businessTime';
import { FailedCard } from '../cards/FailedCard';
import { HistoryCard } from '../cards/HistoryCard';
import { UnassignedDueCard } from '../cards/UnassignedDueCard';
import { SampleContext } from '../useDashboard';

const openOrder = vi.hoisted(() => vi.fn());
vi.mock('@/store/alertsContext', () => ({ useAlerts: () => ({ openOrder }) }));
vi.mock('@/state/AuthProvider', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

const order = (over: Partial<DashboardUnassignedOrder>): DashboardUnassignedOrder => ({
  id: 'o1',
  orderNo: 'DRZ-20261230-0001',
  clientReference: null,
  receiverName: 'Ann Lee',
  city: 'Toronto',
  clientId: 'c1',
  deliverBefore: '2026-12-30T22:00:00Z',
  senderName: 'Depot',
  senderCity: 'Mississauga',
  qty: 2,
  weightLb: 12.5,
  cubic: 0.0479,
  instructions: null,
  services: null,
  ...over,
});

const customer = (id: string, name: string, orders: number) => ({ id, name, orders, qty: 3, weightLb: 20, cubic: 1.25 });

const dto = (over: Partial<DashboardDto>): DashboardDto => ({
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
  ...over,
});

const client = new QueryClient();
const page = (card: ReactNode, data: DashboardDto) => (
  <QueryClientProvider client={client}>
    <MemoryRouter>
      <SampleContext.Provider value={data}>{card}</SampleContext.Provider>
    </MemoryRouter>
  </QueryClientProvider>
);

/** Where a link goes, as its page reads it. */
const target = (el: HTMLElement) => Object.fromEntries(new URL(el.getAttribute('href')!, 'http://x').searchParams);

beforeEach(() => {
  openOrder.mockClear();
  setBusinessTimeZone('America/Toronto');
});

describe('Due Today, Unassigned', () => {
  const daraz = customer('c1', 'Daraz', 1);
  const tcs = customer('c2', 'TCS', 140);
  const unassigned = {
    customers: [tcs, daraz],
    rows: [order({}), order({ id: 'o2', clientId: 'c2', orderNo: 'TCS-1', clientReference: 'PO-77' })],
  };
  const chosen = () => screen.getByRole('button', { pressed: true }).textContent;

  it('starts on the first customer and keeps the choice through a refresh', async () => {
    const user = userEvent.setup();
    const { rerender } = render(page(<UnassignedDueCard />, dto({ unassigned })));
    expect(chosen()).toBe('TCS');
    const orders = screen.getByRole('table', { name: 'Orders of TCS' });
    expect(within(orders).getByText('PO-77')).toBeInTheDocument();
    expect(within(orders).getByText('TCS-1')).toBeInTheDocument();

    // Another first customer is not another choice.
    rerender(page(<UnassignedDueCard />, dto({ unassigned: { ...unassigned, customers: [daraz, tcs] } })));
    expect(chosen()).toBe('TCS');

    await user.click(screen.getByRole('button', { name: 'Daraz' }));
    expect(chosen()).toBe('Daraz');
    rerender(page(<UnassignedDueCard />, dto({ unassigned: { ...unassigned } })));
    expect(chosen()).toBe('Daraz');
    expect(screen.getByRole('table', { name: 'Orders of Daraz' })).toBeInTheDocument();

    // Gone after a refresh: back to the first.
    rerender(page(<UnassignedDueCard />, dto({ unassigned: { ...unassigned, customers: [tcs] } })));
    expect(chosen()).toBe('TCS');
  });

  it('marks an order overdue from the day after, on the business calendar', () => {
    const rows = [
      // 23:59 on the 29th and 00:00 on the 30th in Toronto; both the 30th in UTC.
      order({ id: 'a', orderNo: 'LATE', deliverBefore: '2026-12-30T04:59:00Z' }),
      order({ id: 'b', orderNo: 'TODAY', deliverBefore: '2026-12-30T05:00:00Z' }),
    ];
    render(page(<UnassignedDueCard />, dto({ unassigned: { customers: [customer('c1', 'Daraz', 2)], rows } })));
    const late = screen.getByRole('button', { name: 'LATE' }).closest('tr')!;
    const today = screen.getByRole('button', { name: 'TODAY' }).closest('tr')!;
    expect(late).toHaveTextContent('Dec 29, 11:59 PM');
    expect(late).toHaveTextContent('Overdue');
    expect(today).toHaveTextContent('Dec 30, 12:00 AM');
    expect(today).not.toHaveTextContent('Overdue');
  });

  it('says how many are shown and links to the rest', async () => {
    const user = userEvent.setup();
    render(page(<UnassignedDueCard />, dto({ unassigned })));
    expect(screen.getByText(/Showing 1 of 140/)).toBeInTheDocument();
    expect(target(screen.getByRole('link', { name: 'View all' }))).toEqual({
      board: 'unassigned-due',
      client: 'c2',
      who: 'TCS',
    });
    expect(target(screen.getByRole('link', { name: 'View more' }))).toEqual({ board: 'unassigned-due' });

    await user.click(screen.getByRole('button', { name: 'Daraz' }));
    expect(screen.queryByText(/Showing/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'View all' })).toBeNull();
  });

  it('still links when none of a customer’s orders were sent along', () => {
    render(page(<UnassignedDueCard />, dto({ unassigned: { customers: [customer('c9', 'Apple', 3)], rows: [] } })));
    expect(screen.getByText(/Showing 0 of 3/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View all' })).toBeInTheDocument();
  });

  it('opens an order once, by mouse and by keyboard', async () => {
    const user = userEvent.setup();
    render(page(<UnassignedDueCard />, dto({ unassigned })));
    await user.click(screen.getByText('Ann Lee'));
    expect(openOrder.mock.calls).toEqual([['o2']]);
    screen.getByRole('button', { name: /PO-77/ }).focus();
    await user.keyboard('{Enter}');
    expect(openOrder.mock.calls).toEqual([['o2'], ['o2']]);
  });

  it('is empty without customers', () => {
    render(page(<UnassignedDueCard />, dto({})));
    expect(screen.getByText('No data found')).toBeInTheDocument();
  });
});

describe('Recent Failed Tasks', () => {
  it('names the address and the receiver, and opens the order', async () => {
    const user = userEvent.setup();
    const at = new Date(Date.now() - 24 * 60_000).toISOString();
    const failed = [
      { id: 'f1', orderNo: 'A-1', clientReference: null, receiverName: 'Bo Chan', line1: '12 King St', city: 'Toronto', at },
    ];
    render(page(<FailedCard />, dto({ failed })));
    const row = screen.getByRole('button', { name: /12 King St, Toronto/ });
    expect(row).toHaveTextContent('Bo Chan');
    expect(row).toHaveTextContent('Failed');
    expect(row).toHaveTextContent('24 min ago');
    await user.click(row);
    expect(openOrder).toHaveBeenCalledWith('f1');
    expect(target(screen.getByRole('link', { name: 'View more' }))).toEqual({ tab: 'failed', board: 'failed' });
  });
});

describe('Task History', () => {
  const history = [
    { day: '2026-12-27', created: 4, completed: 2 },
    { day: '2026-12-28', created: 31, completed: 12 },
    { day: '2026-12-29', created: 0, completed: 9 },
    { day: '2026-12-30', created: 7, completed: 0 },
  ];
  const cells = () =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((r) => [...r.children].map((c) => c.textContent));

  it('carries the numbers in a table, by calendar day', () => {
    // West of UTC, where a day string read as a moment would be the day before.
    render(page(<HistoryCard />, dto({ history })));
    expect(cells()).toEqual([
      ['Sun 27', '4', '2'],
      ['Mon 28', '31', '12'],
      ['Tue 29', '0', '9'],
      ['Wed 30', '7', '0'],
    ]);
    expect(screen.queryByRole('link', { name: 'View more' })).toBeNull();
  });

  it('shows a day’s numbers on hover and on focus', async () => {
    const user = userEvent.setup();
    render(page(<HistoryCard />, dto({ history })));
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.hover(screen.getByLabelText('Mon 28: 31 created, 12 completed'));
    expect(screen.getByRole('tooltip')).toHaveTextContent('Mon 28Created31Completed12');
    await user.unhover(screen.getByLabelText('Mon 28: 31 created, 12 completed'));
    expect(screen.queryByRole('tooltip')).toBeNull();
    await user.tab();
    expect(screen.getByRole('tooltip')).toHaveTextContent('Sun 27');
  });

  it.each([
    ['one day', [{ day: '2026-12-30', created: 5, completed: 5 }]],
    ['nothing at all', history.map((d) => ({ ...d, created: 0, completed: 0 }))],
  ])('draws a chart for %s', (_name, days) => {
    const { container } = render(page(<HistoryCard />, dto({ history: days })));
    expect(screen.queryByText('No data found')).toBeNull();
    expect(cells()).toHaveLength(days.length);
    expect(container.querySelectorAll('svg path')).toHaveLength(4);
    expect(container.innerHTML).not.toMatch(/NaN|Infinity/);
  });

  it.each([
    [0, ['0', '1', '2']],
    [1, ['0', '1', '2']],
    [4, ['0', '2', '4']],
    [31, ['0', '20', '40']],
    [61, ['0', '25', '50', '75']],
    [1000, ['0', '500', '1,000']],
  ])('has whole numbers from 0 on the axis for a highest day of %i', (created, axis) => {
    const { container } = render(page(<HistoryCard />, dto({ history: [{ day: '2026-12-30', created, completed: 0 }] })));
    const labels = [...container.querySelectorAll('span.absolute')].map((s) => s.textContent).filter(Boolean);
    expect(labels).toEqual(axis);
  });
});
