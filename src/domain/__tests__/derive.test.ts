import { describe, expect, it } from 'vitest';
import {
  EMPTY_FILTERS,
  driversWithLoad,
  isLate,
  itemsGrandTotal,
  matchDate,
  presetRange,
  totals,
  visibleRows,
} from '@/domain/derive';
import { mainNumber } from '@/domain/format';
import type { TaskTab } from '@/domain/status';
import { makeTask } from '@/test/factory';
import type { Task, TaskItem } from '@/domain/types';

const item = (o: Partial<TaskItem>): TaskItem => ({
  id: 'i',
  barcode: '',
  description: 'P',
  qty: 1,
  weightLb: null,
  lengthIn: null,
  widthIn: null,
  heightIn: null,
  cubic: null,
  ...o,
});

describe('visibleRows', () => {
  it('shows each tab its own orders, and a new one in Active as well', () => {
    const tasks = [
      makeTask({ id: 'fresh', status: 'UNASSIGNED', isNew: true }),
      makeTask({ id: 'returned', status: 'UNASSIGNED', isNew: false }),
      makeTask({ id: 'assigned', status: 'ASSIGNED' }),
      // Assigned on this screen a moment ago, and the server's answer is not here yet.
      makeTask({ id: 'justAssigned', status: 'ASSIGNED', isNew: true }),
      makeTask({ id: 'moving', status: 'EN_ROUTE_TO_DELIVERY' }),
      makeTask({ id: 'done', status: 'DELIVERED' }),
      makeTask({ id: 'failed', status: 'FAILED' }),
      makeTask({ id: 'cancelled', status: 'CANCELLED' }),
      makeTask({ id: 'later', status: 'A_LATER_STATUS' as never }),
    ];
    const inTab = (tab: TaskTab) => visibleRows(tasks, { ...EMPTY_FILTERS, tab }).map((t) => t.id);
    expect(inTab('active')).toEqual(['fresh', 'returned', 'assigned', 'justAssigned', 'moving', 'later']);
    expect(inTab('new')).toEqual(['fresh']);
    expect(inTab('completed')).toEqual(['done']);
    expect(inTab('failed')).toEqual(['failed']);
    expect(inTab('cancelled')).toEqual(['cancelled']);
  });

  it('narrows a tab by the filters', () => {
    const tasks = [
      makeTask({ id: 'a', status: 'ASSIGNED', recipient: 'Alice' }),
      makeTask({ id: 'b', status: 'AT_PICKUP', recipient: 'Bob' }),
    ];
    expect(visibleRows(tasks, EMPTY_FILTERS).map((t) => t.id)).toEqual(['a', 'b']);
    expect(visibleRows(tasks, { ...EMPTY_FILTERS, fStatus: ['AT_PICKUP'] }).map((t) => t.id)).toEqual(['b']);
    expect(visibleRows(tasks, { ...EMPTY_FILTERS, tableQ: 'alice' }).map((t) => t.id)).toEqual(['a']);
    expect(
      visibleRows(tasks, { ...EMPTY_FILTERS, fStatus: ['AT_PICKUP'], tableQ: 'alice' }).map((t) => t.id),
    ).toEqual([]);
  });

  it('finds an order by our number and by its External ID', () => {
    const tasks = [
      makeTask({ id: 'a', orderNo: 'DRZ-20261224-0001', externalId: 'PO-1001' }),
      makeTask({ id: 'b', orderNo: 'DRZ-20261224-0002', externalId: 'DRZ-20261224-0002' }),
    ];
    const found = (tableQ: string) => visibleRows(tasks, { ...EMPTY_FILTERS, tableQ }).map((t) => t.id);

    expect(found('po-1001')).toEqual(['a']);
    expect(found('drz-20261224-0001')).toEqual(['a']);
    expect(found('0002')).toEqual(['b']);
  });

  it('sorts Consignment No by the number on screen, with 999 before 1001', () => {
    const row = (n: number, externalId = '') => makeTask({ orderNo: `DRZ-20261224-000${n}`, externalId });
    const tasks = [row(9), row(1, '1001'), row(8), row(2, 'ABC-10'), row(3, '999'), row(4, 'ABC-2'), row(5, '10')];
    const sorted = (sortDir: 'asc' | 'desc') =>
      visibleRows(tasks, { ...EMPTY_FILTERS, sortKey: 'orderNo', sortDir }).map(mainNumber);

    const up = ['10', '999', '1001', 'ABC-2', 'ABC-10', 'DRZ-20261224-0008', 'DRZ-20261224-0009'];
    expect(sorted('asc')).toEqual(up);
    expect(sorted('desc')).toEqual([...up].reverse());
  });
});

describe('HIGH priority orders', () => {
  const order = (id: string, priority: Task['priority'], status: Task['status'], qty = 1) =>
    makeTask({ id, priority, status, qty, isNew: status === 'UNASSIGNED' });
  const ids = (tasks: Task[], f: Partial<typeof EMPTY_FILTERS> = {}) =>
    visibleRows(tasks, { ...EMPTY_FILTERS, ...f }).map((t) => t.id);

  it('come first while they are open, in the order the list has them', () => {
    const tasks = [
      order('a', 'Normal', 'UNASSIGNED'),
      order('b', 'High', 'AT_DELIVERY'),
      order('c', 'Low', 'ASSIGNED'),
      order('d', 'High', 'UNASSIGNED'),
    ];
    expect(ids(tasks)).toEqual(['b', 'd', 'a', 'c']);
    expect(ids(tasks, { tab: 'new' })).toEqual(['d', 'a']);
  });

  it('stay first whatever the table is sorted by, both ways', () => {
    const tasks = [
      order('n1', 'Normal', 'ASSIGNED', 1),
      order('h2', 'High', 'ASSIGNED', 2),
      order('n9', 'Normal', 'ASSIGNED', 9),
      order('h5', 'High', 'ASSIGNED', 5),
    ];
    expect(ids(tasks, { sortKey: 'qty', sortDir: 'asc' })).toEqual(['h2', 'h5', 'n1', 'n9']);
    expect(ids(tasks, { sortKey: 'qty', sortDir: 'desc' })).toEqual(['h5', 'h2', 'n9', 'n1']);
    expect(ids(tasks, { sortKey: 'priority', sortDir: 'desc' })).toEqual(['h2', 'h5', 'n1', 'n9']);
  });

  it('are like any other once completed, failed or cancelled', () => {
    for (const [tab, status] of [['completed', 'DELIVERED'], ['failed', 'FAILED'], ['cancelled', 'CANCELLED']] as const) {
      expect(ids([order('a', 'Normal', status), order('b', 'High', status)], { tab })).toEqual(['a', 'b']);
    }
  });
});

describe('matchDate', () => {
  const today = new Date(2026, 5, 27); // 2026-06-27
  const on = (d: string) => makeTask({ deliverBeforeFull: d });
  const withRange = (key: string) => {
    const { from, to } = presetRange(key, today);
    return { ...EMPTY_FILTERS, dateFrom: from, dateTo: to };
  };

  it('filters by preset-resolved date range', () => {
    expect(matchDate(on('2026-06-27 10:00 AM'), withRange('today'))).toBe(true);
    expect(matchDate(on('2026-06-28 10:00 AM'), withRange('today'))).toBe(false);
    expect(matchDate(on('2026-06-26 10:00 AM'), withRange('overdue'))).toBe(true);
    expect(matchDate(on('2026-06-29 10:00 AM'), withRange('next3'))).toBe(true);
    expect(matchDate(on('2026-07-10 10:00 AM'), withRange('next7'))).toBe(false);
  });

  it('filters by time-of-day window', () => {
    const f = (timeFrom: number, timeTo: number) => ({ ...EMPTY_FILTERS, timeFrom, timeTo });
    expect(matchDate(on('2026-06-27 10:00 AM'), f(540, 720))).toBe(true); // 600 ∈ [540,720]
    expect(matchDate(on('2026-06-27 10:00 AM'), f(0, 60))).toBe(false); // 600 > 60
  });

  it('does not exclude dirty/missing dates', () => {
    expect(matchDate(on(''), withRange('today'))).toBe(true);
  });
});

describe('totals + itemsGrandTotal', () => {
  it('counts the rows', () => {
    expect(totals([makeTask(), makeTask()])).toEqual({ count: 2 });
  });

  it('sums item qty/weight/cubic, treating blank figures as 0', () => {
    const g = itemsGrandTotal([
      item({ qty: 2, weightLb: 14, cubic: 0.0479 }),
      item({ qty: 1, weightLb: 1.9, cubic: 0.0069 }),
      item({ qty: 1, weightLb: null, cubic: null }),
    ]);
    expect(g).toEqual({ qty: 4, weightLb: 15.9, cubic: 0.0548 });
  });

  it('derives cubic from dimensions when an item carries none', () => {
    const g = itemsGrandTotal([item({ lengthIn: 15, widthIn: 13, heightIn: 15 })]);
    expect(g.cubic).toBe(0.0479);
  });
});

describe('driversWithLoad', () => {
  it('counts assigned tasks per driver', () => {
    const tasks = [
      makeTask({ driver: 'A', driverAssigned: true }),
      makeTask({ driver: 'A', driverAssigned: true }),
      makeTask({ driver: 'B', driverAssigned: true }),
    ];
    const loads = driversWithLoad(
      [
        { id: '1', name: 'A', code: '', mobile: '' },
        { id: '2', name: 'B', code: '', mobile: '' },
      ],
      tasks,
    );
    expect(loads.find((d) => d.name === 'A')?.load).toBe(2);
    expect(loads.find((d) => d.name === 'B')?.load).toBe(1);
  });
});

describe('isLate', () => {
  const now = new Date(2026, 11, 30, 12, 0);
  const late = (deliverBeforeFull: string, status: Task['status'] = 'ASSIGNED') =>
    isLate(makeTask({ deliverBeforeFull, status }), now);

  it('is past its delivery time, by the business clock', () => {
    expect(late('2026-12-30 11:59 AM')).toBe(true);
    expect(late('2026-12-30 12:00 PM')).toBe(false);
    expect(late('2026-12-29 11:00 PM')).toBe(true);
    expect(late('2027-01-01 8:00 AM')).toBe(false);
  });

  it('is never an order that is over, or one without a delivery time', () => {
    for (const s of ['DELIVERED', 'FAILED', 'CANCELLED'] as const) expect(late('2026-12-29 9:00 AM', s)).toBe(false);
    expect(late('')).toBe(false);
  });
});

describe('sorting by our number', () => {
  it('leaves the orders that go by it at the end, both ways', () => {
    const tasks = [
      makeTask({ id: 'blank', orderNo: 'A-1', externalId: '' }),
      makeTask({ id: 'ten', orderNo: 'A-10', externalId: 'PO-1' }),
      makeTask({ id: 'nine', orderNo: 'A-9', externalId: 'PO-2' }),
    ];
    const ids = (sortDir: 'asc' | 'desc') =>
      visibleRows(tasks, { ...EMPTY_FILTERS, sortKey: 'ourNo', sortDir }).map((t) => t.id);
    expect(ids('asc')).toEqual(['nine', 'ten', 'blank']);
    expect(ids('desc')).toEqual(['ten', 'nine', 'blank']);
  });
});
