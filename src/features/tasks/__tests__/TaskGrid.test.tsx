import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Task } from '@/domain/types';
import { makeTask } from '@/test/factory';
import { TaskTable } from '../components/TaskTable';
import type { ColumnHandlers } from '../components/taskColumns';
import { NO_FILTERS, filterOptions, matchColumns } from '../columnFilters';
import { COLUMNS } from '../tasks.types';

/** One order is one line: what its cells say, and what they open. */

const DEFAULTS = COLUMNS.filter((c) => c.default).map((c) => c.key);
const h = {
  onView: vi.fn(),
  onAssign: vi.fn(),
  onChangeStatus: vi.fn(),
  onEdit: vi.fn(),
  onSort: vi.fn(),
  onOpenTableSettings: vi.fn(),
  onOpenOpsLog: vi.fn(),
  onOpenChat: vi.fn(),
  sortKey: 'qty',
  sortDir: 'desc',
} as unknown as ColumnHandlers;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-30T17:00:00Z') }); // noon in Toronto
});
afterEach(() => vi.useRealTimers());

function show(tasks: Task[], keys = DEFAULTS) {
  render(
    <TaskTable
      phone={false}
      rows={tasks}
      visibleKeys={keys}
      selected={[]}
      onToggleRow={() => {}}
      onToggleAll={() => {}}
      allChecked={false}
      handlers={h}
      filterRows={tasks}
      columnFilters={NO_FILTERS}
      onColumnFilter={() => {}}
    />,
  );
}
/** The cells of the n-th order by column title. */
const cells = (n = 0) => {
  const heads = screen.getAllByRole('columnheader').map((th) => th.textContent);
  const row = screen.getAllByLabelText('Select row')[n]!.closest('tr')!;
  return (title: string) => row.children[heads.indexOf(title)] as HTMLElement;
};
const signs = () => screen.queryAllByRole('img').map((e) => e.getAttribute('aria-label'));

describe('a row of the orders table', () => {
  it('keeps our number in a column of its own, blank when the order goes by it', () => {
    show([
      makeTask({ orderNo: 'DRZ-1', externalId: 'PO-1' }),
      makeTask({ orderNo: 'DRZ-2', externalId: 'DRZ-2' }),
    ]);
    expect([cells(0)('Consignment No').textContent, cells(0)('Our No').textContent]).toEqual(['PO-1', 'DRZ-1']);
    expect([cells(1)('Consignment No').textContent, cells(1)('Our No').textContent]).toEqual(['DRZ-2', '–']);
  });

  it('says HIGH once', () => {
    show([makeTask({ priority: 'High' })]);
    expect(screen.getAllByText('HIGH')).toHaveLength(1);
    expect(cells()('Priority')).toHaveTextContent('HIGH');
  });

  it('is red only for a HIGH order that is still open; a late one has just its clock', () => {
    const late = { deliverBeforeFull: '2026-12-29 9:00 AM', deliverBefore: 'Dec 29 9:00 AM' };
    show([
      makeTask({ priority: 'High' }),
      makeTask(late),
      makeTask({ priority: 'High', status: 'DELIVERED' }),
      makeTask({ priority: 'High', status: 'FAILED' }),
      makeTask({ priority: 'High', status: 'CANCELLED' }),
    ]);
    const red = screen.getAllByLabelText('Select row').map((box) => /bg-danger/.test(box.closest('tr')!.className));
    expect(red).toEqual([true, false, false, false, false]);
    expect(signs()).toEqual(['Late: it had to be delivered by Dec 29 9:00 AM']);
    // The priority stays readable, without the red.
    expect(screen.getAllByText('HIGH')).toHaveLength(1);
    expect(cells(2)('Priority')).toHaveTextContent('High');
  });

  it('is red on a phone for the same orders', () => {
    render(
      <TaskTable
        phone
        rows={[makeTask({ priority: 'High' }), makeTask({ priority: 'High', status: 'CANCELLED' })]}
        visibleKeys={DEFAULTS}
        selected={[]}
        onToggleRow={() => {}}
        onToggleAll={() => {}}
        allChecked={false}
        handlers={h}
        filterRows={[]}
        columnFilters={NO_FILTERS}
        onColumnFilter={() => {}}
      />,
    );
    expect(screen.getAllByTitle('High priority')).toHaveLength(1);
    expect(screen.getAllByRole('listitem').map((li) => /bg-danger/.test(li.className))).toEqual([true, false]);
  });

  it('says HIGH beside the number when the Priority column is hidden', () => {
    show([makeTask({ priority: 'High' })], ['orderNo', 'driver']);
    expect(cells()('Consignment No')).toHaveTextContent('HIGH');
  });

  it('never shows a word in place of a driver', async () => {
    show([makeTask({ id: 'a' }), makeTask({ id: 'b', driver: 'Dana', driverAssigned: true })]);
    await userEvent.click(within(cells(0)('Driver')).getByRole('button', { name: 'Assign driver' }));
    await userEvent.click(within(cells(1)('Driver')).getByRole('button', { name: 'Dana' }));
    expect(h.onAssign).toHaveBeenNthCalledWith(1, 'a');
    expect(h.onAssign).toHaveBeenNthCalledWith(2, 'b');
  });

  it('writes every date equally long', () => {
    show([makeTask({ createdTime: 'Dec 5 6:16 AM' })]);
    expect(cells()('Created Time')).toHaveTextContent('Dec 05 06:16 AM');
  });

  it('opens what it opened before: the order, its status, its edit card', async () => {
    show([makeTask({ id: 'a', orderNo: 'DRZ-1' })]);
    await userEvent.click(screen.getByRole('button', { name: 'DRZ-1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Unassigned' }));
    await userEvent.click(screen.getByTitle('Edit task'));
    expect([h.onView, h.onChangeStatus, h.onEdit].map((f) => vi.mocked(f).mock.calls)).toEqual([[['a']], [['a']], [['a']]]);
    await userEvent.click(screen.getByTitle('More'));
    await userEvent.click(await screen.findByRole('button', { name: 'Ops Log' }));
    expect(h.onOpenOpsLog).toHaveBeenCalled();
  });

  it('shows by which column the table is sorted', () => {
    show([makeTask()]);
    const sorted = screen.getAllByRole('columnheader').filter((th) => th.hasAttribute('aria-sort'));
    expect(sorted.map((th) => [th.textContent, th.getAttribute('aria-sort')])).toEqual([['Qty', 'descending']]);
  });
});

describe('the signs after the number', () => {
  const log = { count: 2, openActions: 0, cancellation: null, lastAt: null, lastByName: null };

  it('are none for an order with nothing to say', () => {
    show([makeTask({ deliverBeforeFull: '2026-12-30 12:01 PM' })]);
    expect(signs()).toEqual([]);
  });

  it('a clock once the delivery time has passed, but not on an order that is over', () => {
    const due = { deliverBeforeFull: '2026-12-30 11:59 AM', deliverBefore: 'Dec 30 11:59 AM' };
    show([makeTask({ ...due, status: 'AT_DELIVERY' }), makeTask({ ...due, status: 'DELIVERED' })]);
    expect(signs()).toEqual(['Late: it had to be delivered by Dec 30 11:59 AM']);
  });

  it('the notes, or the open action with the notes in its words', () => {
    show([
      makeTask({ opsLog: log as Task['opsLog'] }),
      makeTask({ opsLog: { ...log, openActions: 1 } as Task['opsLog'] }),
    ]);
    expect(signs()).toEqual(['2 notes', '1 open action in the Ops Log · 2 notes']);
  });

  it('a cancellation by the customer', () => {
    const cancellation = { at: '2026-12-30T15:00:00Z', byName: 'Omar' };
    show([makeTask({ status: 'CANCELLED', opsLog: { ...log, count: 0, cancellation } as Task['opsLog'] })]);
    expect(signs()[0]).toMatch(/^Cancelled by customer · .*Omar$/);
  });

  it('a message from the driver, which opens the chat', async () => {
    show([makeTask({ id: 'a', chatUnread: 3 })]);
    await userEvent.click(screen.getByRole('button', { name: '3 unread messages from the driver' }));
    expect(vi.mocked(h.onOpenChat).mock.calls[0]![0].id).toBe('a');
  });

  it('move to the destination when the number is hidden', () => {
    show([makeTask({ dest: '1 King St', opsLog: log as Task['opsLog'] })], ['dest']);
    expect(within(cells()('Destination Address')).getByRole('img', { name: '2 notes' })).toBeInTheDocument();
  });
});

describe('the column filters', () => {
  const task = makeTask({ orderNo: 'DRZ-7', externalId: 'DRZ-7', createdTime: 'Dec 5 6:16 AM', priority: 'High' });
  const passes = (key: string, value: string) => matchColumns(task, { [key]: value }, [key]);

  it('find our number under its own header, where the first column already shows it', () => {
    expect(passes('ourNo', 'drz-7')).toBe(true);
    expect(passes('ourNo', 'drz-8')).toBe(false);
  });

  it('find a time with or without its leading zero', () => {
    expect(passes('createdTime', '6:16')).toBe(true);
    expect(passes('createdTime', 'dec 05 06')).toBe(true);
  });

  it('a list matches the whole value', () => {
    expect(passes('priority', 'High')).toBe(true);
    expect(passes('priority', 'Hi')).toBe(false);
  });

  it('a list keeps the chosen value on offer after the last such order is gone', () => {
    expect(filterOptions([task], 'driver', 'Dana').map((o) => o.label)).toEqual(['No driver', 'Dana']);
  });
});
