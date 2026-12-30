import type { ComponentType } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DashboardDto } from '@/lib/api';
import { boardLink } from '@/domain/orderBoard';
import { businessDate } from '@/domain/businessTime';
import { CustomerCard } from '../cards/CustomerCard';
import { ProgressCard } from '../cards/ProgressCard';
import { StatusCard } from '../cards/StatusCard';
import { TaskOverviewCard } from '../cards/TaskOverviewCard';
import { SAMPLE_DASHBOARD } from '../sample';
import { SampleContext } from '../useDashboard';

vi.mock('@/state/AuthProvider', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

const DAY: DashboardDto = {
  ...SAMPLE_DASHBOARD,
  byStatus: { AT_DELIVERY: 1, UNASSIGNED: 5, ASSIGNED: 12 },
  fresh: 3,
  customers: [
    { id: 'c1', name: 'Daraz', overdue: 2, today: 6, later: 1, delivered: 4 },
    { id: 'c2', name: 'TCS', overdue: 0, today: 0, later: 9, delivered: 0 },
    { id: 'c3', name: 'Apple Express', overdue: 0, today: 0, later: 0, delivered: 7 },
  ],
};
const QUIET: DashboardDto = { ...DAY, byStatus: {}, fresh: 0, customers: [] };

const show = (Card: ComponentType, data: DashboardDto = DAY) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <SampleContext.Provider value={data}>
          <Card />
        </SampleContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const hrefOf = (name: RegExp) => screen.getByRole('link', { name }).getAttribute('href');
const cells = (row: HTMLElement) => within(row).getAllByRole('cell').map((c) => c.textContent);
const rowOf = (name: string) => screen.getByRole('rowheader', { name }).closest('tr')!;

describe('Task Overview', () => {
  it('adds up the other cards and opens exactly those orders', () => {
    show(TaskOverviewCard);
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual([
      'Active18',
      'Completed today11',
      'New3',
      'Due today6',
    ]);
    expect(hrefOf(/^Active/)).toBe('/tasks?board=active');
    expect(hrefOf(/^Completed today/)).toBe('/tasks?tab=completed&board=delivered-today');
    expect(hrefOf(/^New/)).toBe('/tasks?tab=new&board=unassigned');
    expect(hrefOf(/^Due today/)).toBe('/tasks?board=due-today');
  });

  it('shows zeros on a quiet day', () => {
    show(TaskOverviewCard, QUIET);
    expect(screen.getAllByText('0')).toHaveLength(4);
    expect(screen.queryByText('No data found')).toBeNull();
  });
});

describe('Active Tasks by Status', () => {
  it('lists only the statuses in use, in the order of the job', () => {
    show(StatusCard);
    const rows = screen.getAllByRole('link').filter((a) => a.textContent !== 'View more');
    expect(rows.map((a) => a.textContent)).toEqual(['Unassigned5', 'Assigned12', 'At Delivery1']);
    expect(hrefOf(/^Assigned/)).toBe('/tasks?board=active&st=ASSIGNED&who=Assigned');
    expect(hrefOf(/View more/)).toBe('/tasks?board=active');
  });

  it('splits the bar in proportion', () => {
    show(StatusCard);
    expect(screen.getByTitle('Assigned: 12')).toHaveStyle({ flexGrow: '12' });
    expect(screen.getByTitle('At Delivery: 1')).toHaveStyle({ flexGrow: '1' });
    expect(screen.queryByTitle(/^Picked Up/)).toBeNull();
  });

  it('says so when nothing is open', () => {
    show(StatusCard, QUIET);
    expect(screen.getByText('No data found')).toBeInTheDocument();
  });
});

describe("Today's Progress", () => {
  it('shows every customer in the order given, under a row for all of them', () => {
    show(ProgressCard);
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual([
      'All customers',
      'Daraz',
      'TCS',
      'Apple Express',
    ]);
    // Progress, Overdue, Due today, Not due yet, Delivered today, Total
    expect(cells(rowOf('All customers'))).toEqual(['11 of 19 done', '2', '6', '10', '11', '29']);
    expect(cells(rowOf('Daraz'))).toEqual(['4 of 12 done', '2', '6', '1', '4', '13']);
  });

  it('links every number but zero and the total to that customer', () => {
    show(ProgressCard);
    const links = (name: string) => within(rowOf(name)).getAllByRole('link').map((a) => a.getAttribute('href'));
    expect(links('Daraz')).toEqual([
      '/tasks?board=overdue&client=c1&who=Daraz',
      '/tasks?board=due-today&client=c1&who=Daraz',
      '/tasks?board=not-due&client=c1&who=Daraz',
      '/tasks?tab=completed&board=delivered-today&client=c1&who=Daraz',
    ]);
    expect(links('TCS')).toEqual([boardLink({ board: 'not-due', clientId: 'c2', who: 'TCS' })]);
    expect(links('All customers')[0]).toBe('/tasks?board=overdue');
  });

  it('draws the bar from today’s work only', () => {
    show(ProgressCard);
    const bar = (name: string) => rowOf(name).querySelector<HTMLElement>('[style]');
    expect(parseFloat(bar('Daraz')!.style.width)).toBeCloseTo(33.33, 1);
    expect(bar('Apple Express')!.style.width).toBe('100%');
    // Nothing for today: no bar at all, not an empty one.
    expect(bar('TCS')).toBeNull();
    expect(cells(rowOf('TCS'))[0]).toBe('');
  });

  it('marks only a real overdue number red', () => {
    show(ProgressCard);
    expect(within(rowOf('Daraz')).getByText('2')).toHaveClass('text-destructive');
    expect(within(rowOf('TCS')).getAllByText('0')[0]).toHaveClass('text-muted-foreground');
  });

  it('says so when there is nothing to show', () => {
    show(ProgressCard, QUIET);
    expect(screen.getByText('No data found')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('Active Tasks by Customer', () => {
  it('puts the customer with most open orders first and leaves out who has none', () => {
    const more = { id: 'c4', name: 'Acme & Sons', overdue: 5, today: 5, later: 10, delivered: 0 };
    show(CustomerCard, { ...DAY, customers: [...DAY.customers, more] });
    const rows = screen.getAllByRole('link').filter((a) => a.textContent !== 'View more');
    expect(rows.map((a) => a.textContent)).toEqual(['Acme & Sons20', 'Daraz9', 'TCS9']);
    expect(rows[0]).toHaveAttribute('href', '/tasks?board=active&client=c4&who=Acme+%26+Sons');
    expect(rows.map((a) => a.querySelector<HTMLElement>('[style]')!.style.width)).toEqual(['100%', '45%', '45%']);
    expect(hrefOf(/View more/)).toBe('/tasks?board=active');
  });

  it('says so when only finished work is left', () => {
    show(CustomerCard, { ...DAY, customers: [DAY.customers[2]] });
    expect(screen.getByText('No data found')).toBeInTheDocument();
  });
});

describe('the sample', () => {
  it('agrees with itself, as a real answer does', () => {
    const { byStatus, customers, drivers, fresh, history, unassigned, day } = SAMPLE_DASHBOARD;
    const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
    const open = sum(Object.values(byStatus));
    expect(sum(customers.map((c) => c.overdue + c.today + c.later))).toBe(open);
    expect(sum(drivers.map((d) => d.open))).toBe(open - byStatus.UNASSIGNED);
    expect(fresh).toBeLessThanOrEqual(byStatus.UNASSIGNED);
    expect(history.at(-1)).toMatchObject({ day, completed: sum(customers.map((c) => c.delivered)) });
    expect(sum(unassigned.customers.map((c) => c.orders))).toBe(unassigned.rows.length);
    const due = unassigned.rows.map((r) => r.deliverBefore);
    expect(due).toEqual([...due].sort());
    expect(due.every((at) => businessDate(at) <= day)).toBe(true);
  });
});
