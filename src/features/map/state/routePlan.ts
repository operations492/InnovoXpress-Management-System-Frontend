import { businessClock, businessDate, businessTodayISO } from '@/domain/businessTime';
import { mainNumber, shortDate } from '@/domain/format';
import { isClosedOff, statusLabel, stepOf } from '@/domain/status';
import type { Task } from '@/domain/types';
import type {
  LateStopDto,
  OrdersChangedDetails,
  RouteDto,
  RouteRefDto,
  RouteStopDto,
  UnplacedStopDto,
} from '@/lib/api';

/*
 * The Assign & route window, as pure functions: which of the selected orders can
 * go on the route, and the words for it.
 *
 * The server sorts by the same rules and has the last word, because an order can
 * change while the window is open. This is what the operator confirms. No React
 * import, so every case can be asserted directly. See __tests__/routePlan.test.ts.
 */

/** What the window needs to know of an order. A `MapPinDto` fits as it is. */
export interface RoutableOrder {
  id: string;
  orderNo: string;
  clientReference?: string | null;
  status: string;
  driver: { id: string; name: string } | null;
  senderLat: number | null;
  senderLng: number | null;
  senderLine1: string;
  senderCity: string;
  receiverLat: number | null;
  receiverLng: number | null;
  /** The unfinished route the order is on. */
  route?: RouteRefDto | null;
  /** The customer called it off in the Ops Log. Known for table rows; pins do not carry it. */
  cancellationOnFile?: boolean;
}

/** A row of the consignments table, for the same window. */
export function taskToRoutable(t: Task): RoutableOrder {
  return {
    id: t.id,
    orderNo: t.orderNo,
    clientReference: t.externalId,
    status: t.status,
    driver: t.driverId ? { id: t.driverId, name: t.driver } : null,
    senderLat: t.dispatchLat,
    senderLng: t.dispatchLng,
    senderLine1: t.dispatchAddress,
    senderCity: t.dispatchCity,
    receiverLat: t.destLat,
    receiverLng: t.destLng,
    route: t.route,
    cancellationOnFile: !!t.opsLog?.cancellation,
  };
}

/** The goods have left the sender: this order needs no pickup, and only its own driver can deliver it. */
export function isCollected(status: string): boolean {
  return stepOf(status) >= stepOf('PICKED_UP');
}

export interface RouteSort {
  /** Free: will be assigned. */
  assign: RoutableOrder[];
  /** Already with this driver and on no route. */
  mine: RoutableOrder[];
  /** With another driver and not picked up yet. Only moved once the operator confirms. */
  fromDrivers: { driverId: string; name: string; orders: RoutableOrder[] }[];
  /** On another of this driver's routes and not picked up yet. */
  fromRoutes: { route: RouteRefDto; orders: RoutableOrder[] }[];
  /** Adding: already on that route, so not sent again. */
  onTarget: RoutableOrder[];
  leftOut: { order: RoutableOrder; reason: string }[];
  /** What the request carries, in the order it was selected. */
  included: RoutableOrder[];
  /** Those of `included` that leave another driver or route: the request's `moveIds`. */
  moveIds: string[];
}

/** Why nobody could put this order on a route, or null. The server's rules, order and words. */
function notRoutable(o: RoutableOrder): string | null {
  if (o.status === 'DELIVERED') return 'Already delivered';
  if (isClosedOff(o.status)) return `Marked ${statusLabel(o.status)}`;
  if (o.cancellationOnFile) return 'Cancelled by the customer';
  const { receiverLat: lat, receiverLng: lng } = o;
  // (0, 0) is what a failed address lookup leaves behind.
  if (lat === null || lng === null || (lat === 0 && lng === 0)) return 'No delivery pin';
  return null;
}

/**
 * Sorts a selection for one driver.
 *
 * @param driverId      null while no driver is picked yet
 * @param targetRouteId the route that is added to, or null for a new one
 * @param refused       what the server refused last time, by order id (`refusedOrders`)
 * @param moveOthers    the operator ticked "Move 4 from Bilal to Ali"
 */
export function sortForRoute(
  orders: RoutableOrder[],
  driverId: string | null,
  targetRouteId: string | null,
  refused: ReadonlyMap<string, string>,
  moveOthers = false,
): RouteSort {
  const sort: RouteSort = {
    assign: [],
    mine: [],
    fromDrivers: [],
    fromRoutes: [],
    onTarget: [],
    leftOut: [],
    included: [],
    moveIds: [],
  };
  const drivers = new Map<string, RouteSort['fromDrivers'][number]>();
  const routes = new Map<string, RouteSort['fromRoutes'][number]>();

  const include = (order: RoutableOrder, moved: boolean) => {
    sort.included.push(order);
    if (moved) sort.moveIds.push(order.id);
  };

  for (const order of orders) {
    const { driver, route } = order;
    if (route && route.id === targetRouteId) {
      sort.onTarget.push(order);
      continue;
    }
    const reason = refused.get(order.id) ?? notRoutable(order);
    if (reason) {
      sort.leftOut.push({ order, reason });
    } else if (!driver) {
      sort.assign.push(order);
      include(order, false);
    } else if (driver.id !== driverId) {
      if (isCollected(order.status)) {
        sort.leftOut.push({ order, reason: `Already picked up by ${driver.name}` });
        continue;
      }
      let group = drivers.get(driver.id);
      if (!group) {
        group = { driverId: driver.id, name: driver.name, orders: [] };
        drivers.set(driver.id, group);
        sort.fromDrivers.push(group);
      }
      group.orders.push(order);
      if (moveOthers) include(order, true);
    } else if (route) {
      if (isCollected(order.status)) {
        sort.leftOut.push({ order, reason: `Already picked up on ${routeName(route)}` });
        continue;
      }
      let group = routes.get(route.id);
      if (!group) {
        group = { route, orders: [] };
        routes.set(route.id, group);
        sort.fromRoutes.push(group);
      }
      group.orders.push(order);
      include(order, true);
    } else {
      sort.mine.push(order);
      include(order, false);
    }
  }
  return sort;
}

/**
 * How many added orders the driver must go back to the pickup for; 0 while they
 * may still be there. Picked Up alone does not mean they have left: with a stop
 * scanned, the rest can still be loading.
 */
export function mustGoBackFor(target: RouteDto, added: RoutableOrder[]): number {
  const left = target.stops.some((s) => stepOf(s.status) >= stepOf('EN_ROUTE_TO_DELIVERY'));
  return left ? added.filter((o) => !isCollected(o.status)).length : 0;
}

/** "Route 2", or "Route 2 · Dec 23" for one created on another day. */
export function routeName(
  route: { routeNo: number; routeDate: string | null },
  today: string = businessTodayISO(),
): string {
  const name = `Route ${route.routeNo}`;
  return !route.routeDate || route.routeDate === today ? name : `${name} · ${shortDate(route.routeDate)}`;
}

const NAMED = 5;

/** The first five, then "+3 more": a route can have hundreds of stops. */
function nameFew(names: string[]): string {
  const rest = names.length - NAMED;
  return names.slice(0, NAMED).join(', ') + (rest > 0 ? `, +${rest} more` : '');
}

/**
 * The late stops of the last planning, against the deadlines of now. The arrival times
 * hold as long as the order of the stops does, but a Deliver before can be edited at any
 * moment. By whole minutes, as on the server.
 */
export function stillLate(late: LateStopDto[] | undefined, stops: RouteStopDto[]): LateStopDto[] {
  const minute = (iso: string) => Math.floor(Date.parse(iso) / 60_000);
  const deadlines = new Map(stops.map((s) => [s.consignmentId, s.deliverBefore]));
  return (late ?? []).flatMap((stop) => {
    const dueAt = deadlines.get(stop.consignmentId);
    return dueAt && minute(stop.arrivesAt) > minute(dueAt) ? [{ ...stop, dueAt }] : [];
  });
}

/** "2 stops will arrive late: ABC (12:20 PM, due 12:00 PM), …". Empty when none is late. */
export function lateText(late: LateStopDto[] | undefined): string {
  if (!late?.length) return '';
  const names = late.map((stop) => {
    const { arrivesAt, dueAt } = stop;
    const [arrives, due] = [businessDate(arrivesAt), businessDate(dueAt)];
    // Without the day, "9:20 AM, due 9:00 PM" would read as early.
    const day = (iso: string) => (arrives === due ? '' : `${shortDate(iso)} `);
    return `${mainNumber(stop)} (${day(arrives)}${businessClock(arrivesAt)}, due ${day(due)}${businessClock(dueAt)})`;
  });
  return `${late.length} ${late.length === 1 ? 'stop' : 'stops'} will arrive late: ${nameFew(names)}`;
}

/** The stops Google left out. The server keeps them on the route, last. Empty when there are none. */
export function unplacedText(unplaced: UnplacedStopDto[] | undefined): string {
  if (!unplaced?.length) return '';
  const what = unplaced.length === 1 ? '1 stop, so it is last' : `${unplaced.length} stops, so they are last`;
  return `Google could not place ${what}: ${nameFew(unplaced.map(mainNumber))}`;
}

/**
 * The orders a 409 `ORDERS_CHANGED` names, with the server's reason for each, for
 * `sortForRoute`. Empty for any other error. Clear it when the window closes, so an
 * order that can go after all is offered again.
 */
export function refusedOrders(err: unknown): Map<string, string> {
  const { code, details } = (err ?? {}) as { code?: string; details?: OrdersChangedDetails };
  const orders = code === 'ORDERS_CHANGED' ? (details?.orders ?? []) : [];
  return new Map(orders.map((o) => [o.id, o.reason]));
}
