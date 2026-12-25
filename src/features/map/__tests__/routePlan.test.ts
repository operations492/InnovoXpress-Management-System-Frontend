import { describe, it, expect } from 'vitest';
import type { SummaryRow } from '@/domain/mappers';
import { summaryToTask } from '@/domain/mappers';
import { ApiError } from '@/lib/api';
import type { RouteDto, RouteRefDto, RouteStopDto } from '@/lib/api';
import {
  isCollected,
  lateText,
  mustGoBackFor,
  refusedOrders,
  routeName,
  sortForRoute,
  stillLate,
  taskToRoutable,
  unplacedText,
  type RoutableOrder,
} from '../state/routePlan';

/*
 * How the Assign & route window sorts a selection. The server sorts the same way
 * and decides; this is what the operator reads before pressing the button.
 */

const ALI = { id: 'ali', name: 'Ali' };
const BILAL = { id: 'bilal', name: 'Bilal' };
const CARL = { id: 'carl', name: 'Carl' };
const ROUTE_1: RouteRefDto = { id: 'r1', routeNo: 1, routeDate: '2026-12-24' };
const ROUTE_2: RouteRefDto = { id: 'r2', routeNo: 2, routeDate: '2026-12-24' };

const order = (id: string, over: Partial<RoutableOrder> = {}): RoutableOrder => ({
  id,
  orderNo: `DRZ-${id}`,
  status: over.driver ? 'ASSIGNED' : 'UNASSIGNED',
  driver: null,
  senderLat: 43.6,
  senderLng: -79.6,
  senderLine1: '6660 Kennedy Rd',
  senderCity: 'Mississauga',
  receiverLat: 43.7,
  receiverLng: -79.4,
  ...over,
});

const ids = (orders: RoutableOrder[]) => orders.map((o) => o.id);
const NONE: ReadonlyMap<string, string> = new Map();

/** Sorted for Ali, on a new route. */
const forAli = (orders: RoutableOrder[], moveOthers = false, target: string | null = null, refused = NONE) =>
  sortForRoute(orders, ALI.id, target, refused, moveOthers);

describe('sortForRoute: what can go on the route', () => {
  it('assigns free orders and keeps this driver’s own', () => {
    const sort = forAli([order('a'), order('b', { driver: ALI })]);

    expect(ids(sort.assign)).toEqual(['a']);
    expect(ids(sort.mine)).toEqual(['b']);
    expect(ids(sort.included)).toEqual(['a', 'b']);
    expect(sort.moveIds).toEqual([]);
    expect(sort.leftOut).toEqual([]);
  });

  it('takes a loose job of this driver at any step, also one already on the van', () => {
    const sort = forAli([
      order('a', { driver: ALI, status: 'AT_PICKUP' }),
      order('b', { driver: ALI, status: 'PICKED_UP' }),
      order('c', { driver: ALI, status: 'AT_DELIVERY' }),
    ]);
    expect(ids(sort.mine)).toEqual(['a', 'b', 'c']);
    expect(ids(sort.included)).toEqual(['a', 'b', 'c']);
  });

  it('moves another driver’s orders only once the operator confirms (cases 2 and 3)', () => {
    const selection = [
      order('a'),
      order('b', { driver: BILAL }),
      order('c', { driver: CARL }),
      order('d', { driver: BILAL, status: 'EN_ROUTE_TO_PICKUP' }),
    ];

    const asked = forAli(selection);
    expect(asked.fromDrivers.map((g) => [g.name, ids(g.orders)])).toEqual([
      ['Bilal', ['b', 'd']],
      ['Carl', ['c']],
    ]);
    expect(ids(asked.included)).toEqual(['a']);
    expect(asked.moveIds).toEqual([]);

    const confirmed = forAli(selection, true);
    // In the order they were selected, not group by group.
    expect(ids(confirmed.included)).toEqual(['a', 'b', 'c', 'd']);
    expect(confirmed.moveIds).toEqual(['b', 'c', 'd']);
  });

  it('leaves out what another driver has already picked up, confirmed or not (case 4)', () => {
    const sort = forAli([order('a'), order('b', { driver: BILAL, status: 'PICKED_UP' })], true);

    expect(ids(sort.included)).toEqual(['a']);
    expect(sort.fromDrivers).toEqual([]);
    expect(sort.leftOut.map((l) => [l.order.id, l.reason])).toEqual([['b', 'Already picked up by Bilal']]);
  });

  it('moves orders from this driver’s other route, and names them in the request (case 10)', () => {
    const sort = forAli([
      order('a', { driver: ALI, route: ROUTE_1 }),
      order('b', { driver: ALI, route: ROUTE_2 }),
      order('c', { driver: ALI, route: ROUTE_1, status: 'AT_PICKUP' }),
      order('d', { driver: ALI, route: ROUTE_1, status: 'PICKED_UP' }),
    ]);

    expect(sort.fromRoutes.map((g) => [g.route.routeNo, ids(g.orders)])).toEqual([
      [1, ['a', 'c']],
      [2, ['b']],
    ]);
    expect(ids(sort.included)).toEqual(['a', 'b', 'c']);
    expect(sort.moveIds).toEqual(['a', 'b', 'c']);
    expect(sort.leftOut.map((l) => l.reason)).toEqual(['Already picked up on Route 1']);
  });

  it('asks about the driver, not the route, for an order on another driver’s route', () => {
    const sort = forAli([order('a', { driver: BILAL, route: ROUTE_1 })]);
    expect(ids(sort.fromDrivers[0]!.orders)).toEqual(['a']);
    expect(sort.fromRoutes).toEqual([]);
  });

  it('names the reason for every order that cannot go on any route', () => {
    const sort = forAli([
      order('a', { driver: ALI, status: 'DELIVERED' }),
      order('b', { driver: ALI, status: 'FAILED' }),
      order('c', { status: 'CANCELLED' }),
      order('d', { receiverLat: null, receiverLng: null }),
      order('e', { cancellationOnFile: true }),
      order('f', { receiverLat: 0, receiverLng: 0 }),
    ]);

    expect(sort.included).toEqual([]);
    expect(sort.leftOut.map((l) => [l.order.id, l.reason])).toEqual([
      ['a', 'Already delivered'],
      ['b', 'Marked Failed'],
      ['c', 'Marked Cancelled'],
      ['d', 'No delivery pin'],
      ['e', 'Cancelled by the customer'],
      ['f', 'No delivery pin'],
    ]);
  });

  it('leaves out what the server refused, in the server’s words', () => {
    const refused = new Map([['b', 'Now with Carl']]);
    const sort = forAli([order('a'), order('b')], false, null, refused);

    expect(ids(sort.included)).toEqual(['a']);
    expect(sort.leftOut).toEqual([{ order: expect.objectContaining({ id: 'b' }), reason: 'Now with Carl' }]);
  });

  it('works before a driver is picked: free orders are in, the rest is with somebody', () => {
    const sort = sortForRoute([order('a'), order('b', { driver: BILAL })], null, null, NONE);
    expect(ids(sort.assign)).toEqual(['a']);
    expect(ids(sort.fromDrivers[0]!.orders)).toEqual(['b']);
  });
});

describe('sortForRoute: adding to a route', () => {
  it('does not send an order that is already on that route', () => {
    const sort = forAli(
      [order('a', { driver: ALI, route: ROUTE_1 }), order('b')],
      false,
      ROUTE_1.id,
    );
    expect(ids(sort.onTarget)).toEqual(['a']);
    expect(ids(sort.included)).toEqual(['b']);
    expect(sort.moveIds).toEqual([]);
  });

  it('says so before anything else, also for an order on the van, delivered or refused before', () => {
    const sort = forAli(
      [
        order('a', { driver: ALI, route: ROUTE_1, status: 'PICKED_UP' }),
        order('b', { driver: ALI, route: ROUTE_1, status: 'DELIVERED' }),
        order('c', { driver: ALI, route: ROUTE_1 }),
      ],
      false,
      ROUTE_1.id,
      new Map([['c', 'Changed while the route was being planned']]),
    );
    expect(ids(sort.onTarget)).toEqual(['a', 'b', 'c']);
    expect(sort.leftOut).toEqual([]);
  });

  it('moves an order from Route 1 when Route 2 is the target', () => {
    const sort = forAli([order('a', { driver: ALI, route: ROUTE_1 })], false, ROUTE_2.id);
    expect(ids(sort.fromRoutes[0]!.orders)).toEqual(['a']);
    expect(sort.moveIds).toEqual(['a']);
  });
});

describe('mustGoBackFor (case 9)', () => {
  const target = (...statuses: string[]) =>
    ({ stops: statuses.map((status) => ({ status }) as RouteStopDto) }) as RouteDto;

  it('counts the added orders still to be collected once the driver has left the pickup', () => {
    const added = [order('a'), order('b', { driver: ALI, status: 'PICKED_UP' }), order('c')];
    expect(mustGoBackFor(target('PICKED_UP', 'EN_ROUTE_TO_DELIVERY'), added)).toBe(2);
    expect(mustGoBackFor(target('DELIVERED', 'PICKED_UP'), added)).toBe(2);
  });

  it('is 0 while the driver may still be loading', () => {
    expect(mustGoBackFor(target('ASSIGNED', 'PICKED_UP', 'AT_PICKUP'), [order('a')])).toBe(0);
  });

  it('is not fooled by a failed stop, which has no place on the path', () => {
    expect(mustGoBackFor(target('FAILED', 'ASSIGNED'), [order('a')])).toBe(0);
  });
});

describe('the words', () => {
  it('names a route by its number, and by its day when that is not today (case 21)', () => {
    expect(routeName(ROUTE_1, '2026-12-24')).toBe('Route 1');
    expect(routeName({ routeNo: 3, routeDate: '2026-12-23' }, '2026-12-24')).toBe('Route 3 · Dec 23');
    // Planned by a server from before the numbers.
    expect(routeName({ routeNo: 1, routeDate: null }, '2026-12-24')).toBe('Route 1');
  });

  const late = (n: number, arrivesAt = '2026-12-24T17:20:00.000Z', dueAt = '2026-12-24T17:00:00.000Z') => ({
    consignmentId: `c${n}`,
    orderNo: `ABC-${n}`,
    arrivesAt,
    dueAt,
  });

  it('names late stops with both times, on the business’s clock (case 33)', () => {
    expect(lateText([late(1)])).toBe('1 stop will arrive late: ABC-1 (12:20 PM, due 12:00 PM)');
    expect(lateText([late(1), late(2)])).toBe(
      '2 stops will arrive late: ABC-1 (12:20 PM, due 12:00 PM), ABC-2 (12:20 PM, due 12:00 PM)',
    );
  });

  it('adds the day when the stop is reached on another day than it was due', () => {
    // 21:00 on the 24th in Toronto is already the 25th in UTC.
    expect(lateText([late(1, '2026-12-25T14:20:00.000Z', '2026-12-25T02:00:00.000Z')])).toBe(
      '1 stop will arrive late: ABC-1 (Dec 25 9:20 AM, due Dec 24 9:00 PM)',
    );
  });

  it('names five and counts the rest', () => {
    const text = lateText([1, 2, 3, 4, 5, 6, 7, 8].map((n) => late(n)));
    expect(text).toMatch(/^8 stops will arrive late: ABC-1 /);
    expect(text).toMatch(/ABC-5 \([^)]*\), \+3 more$/);
    expect(text).not.toContain('ABC-6');
  });

  it('names the stops Google could not place', () => {
    const stop = (n: number) => ({ consignmentId: `c${n}`, orderNo: `ABC-${n}` });
    expect(unplacedText([stop(1)])).toBe('Google could not place 1 stop, so it is last: ABC-1');
    expect(unplacedText([stop(1), stop(2)])).toBe('Google could not place 2 stops, so they are last: ABC-1, ABC-2');
  });

  it('names an order by its External ID when it has one', () => {
    const ref = { clientReference: 'PO-1001' };
    expect(lateText([{ ...late(1), ...ref }])).toBe('1 stop will arrive late: PO-1001 (12:20 PM, due 12:00 PM)');
    expect(unplacedText([{ consignmentId: 'c1', orderNo: 'ABC-1', ...ref }])).toBe(
      'Google could not place 1 stop, so it is last: PO-1001',
    );
  });

  it('says nothing when there is nothing to say', () => {
    expect(lateText([])).toBe('');
    expect(lateText(undefined)).toBe('');
    expect(unplacedText([])).toBe('');
    expect(unplacedText(undefined)).toBe('');
  });
});

describe('stillLate: the late stops against the deadlines of now', () => {
  const late = [
    { consignmentId: 'c1', orderNo: 'ABC-1', arrivesAt: '2026-12-24T17:20:30.000Z', dueAt: '2026-12-24T17:00:00.000Z' },
  ];
  const due = (deliverBefore: string, consignmentId = 'c1') => [{ consignmentId, deliverBefore } as RouteStopDto];

  it('keeps a stop whose deadline did not change', () => {
    expect(stillLate(late, due('2026-12-24T17:00:00.000Z'))).toEqual(late);
  });

  it('drops one whose new deadline is met, to the minute as on the server (case 34)', () => {
    expect(stillLate(late, due('2026-12-24T20:00:00.000Z'))).toEqual([]);
    expect(stillLate(late, due('2026-12-24T17:20:00.000Z'))).toEqual([]);
  });

  it('names the new deadline when that is missed too', () => {
    expect(stillLate(late, due('2026-12-24T17:10:00.000Z'))).toEqual([
      { ...late[0], dueAt: '2026-12-24T17:10:00.000Z' },
    ]);
  });

  it('says nothing of an order that left the route, or when nothing is known', () => {
    expect(stillLate(late, due('2026-12-24T17:00:00.000Z', 'c2'))).toEqual([]);
    expect(stillLate(undefined, due('2026-12-24T17:00:00.000Z'))).toEqual([]);
  });
});

describe('refusedOrders', () => {
  it('gives the server’s reason for each order it names', () => {
    const err = new ApiError(409, 'ORDERS_CHANGED', '2 orders changed', {
      orders: [
        { id: 'a', orderNo: 'DRZ-1', clientReference: null, reason: 'Already picked up by Bilal' },
        { id: 'b', orderNo: null, clientReference: null, reason: 'This order no longer exists' },
      ],
    });
    expect([...refusedOrders(err)]).toEqual([
      ['a', 'Already picked up by Bilal'],
      ['b', 'This order no longer exists'],
    ]);
  });

  it('is empty for any other failure', () => {
    expect(refusedOrders(new Error('Failed to fetch')).size).toBe(0);
    // A validation answer has other details under the same name.
    expect(refusedOrders({ code: 'BAD_REQUEST', details: { orders: ['Required'] } }).size).toBe(0);
    expect(refusedOrders({ code: 'ORDERS_CHANGED' }).size).toBe(0);
    expect(refusedOrders(null).size).toBe(0);
  });
});

describe('taskToRoutable', () => {
  const row: SummaryRow = {
    id: 't1',
    orderNo: 'DRZ-1',
    clientReference: 'PO-1',
    client: { id: 'cl', name: 'Daraz', code: 'DRZ' },
    driver: BILAL,
    serviceLevel: null,
    status: 'ASSIGNED',
    statusLabel: 'Assigned',
    priority: 'NORMAL',
    taskType: 'PICKUP_AND_DELIVERY',
    senderName: 'Depot',
    senderLine1: '6660 Kennedy Rd',
    senderCity: 'Mississauga',
    senderProvince: 'ON',
    senderLat: 43.6,
    senderLng: -79.6,
    receiverName: 'Sana',
    receiverLine1: '214 Bloor St W',
    receiverCity: 'Toronto',
    receiverProvince: 'ON',
    receiverLat: 43.7,
    receiverLng: -79.4,
    pickupAfter: '2026-12-24T14:00:00.000Z',
    pickupBefore: '2026-12-24T16:00:00.000Z',
    deliverAfter: '2026-12-24T16:00:00.000Z',
    deliverBefore: '2026-12-24T22:00:00.000Z',
    generalNote: null,
    createdAt: '2026-12-24T12:00:00.000Z',
    itemCount: 1,
    totalQty: 1,
    totalWeightLb: 1,
    totalCubic: 1,
    route: ROUTE_1,
  };

  it('reads a table row the way the map reads a pin', () => {
    expect(taskToRoutable(summaryToTask(row))).toEqual({
      id: 't1',
      orderNo: 'DRZ-1',
      clientReference: 'PO-1',
      status: 'ASSIGNED',
      driver: BILAL,
      senderLat: 43.6,
      senderLng: -79.6,
      senderLine1: '6660 Kennedy Rd',
      senderCity: 'Mississauga',
      receiverLat: 43.7,
      receiverLng: -79.4,
      route: ROUTE_1,
      cancellationOnFile: false,
    });
  });

  it('knows a free order and a customer’s standing cancellation', () => {
    const task = summaryToTask({
      ...row,
      driver: null,
      status: 'UNASSIGNED',
      route: null,
      opsLog: {
        count: 1,
        openActions: 0,
        cancellation: { at: '2026-12-24T13:00:00.000Z', byName: 'Sara' },
        lastAt: null,
        lastByName: null,
      },
    } as SummaryRow);
    const o = taskToRoutable(task);
    expect(o.driver).toBeNull();
    expect(o.cancellationOnFile).toBe(true);
  });
});

describe('isCollected', () => {
  it('is true from Picked Up on, and never for an order that was closed off', () => {
    expect(['ASSIGNED', 'AT_PICKUP', 'PICKED_UP', 'AT_DELIVERY', 'DELIVERED'].map(isCollected)).toEqual([
      false,
      false,
      true,
      true,
      true,
    ]);
    expect(isCollected('CANCELLED')).toBe(false);
  });
});
