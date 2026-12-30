/**
 * Made-up orders for the small pictures in the Add window. The numbers agree with
 * each other, as they do in a real answer: 52 open orders, 44 delivered today.
 */
import type { DashboardDto, DashboardUnassignedCustomer, DashboardUnassignedOrder } from '@/lib/api';
import { businessNow, businessTodayISO, wallToMoment } from '@/domain/businessTime';

const today = businessTodayISO();

const minutesAgo = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

const dayAgo = (days: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

/** A deadline: this hour of the business day, today or some days back. */
const dueAt = (hour: number, days = 0) => {
  const wall = businessNow();
  wall.setDate(wall.getDate() - days);
  wall.setHours(hour, 0, 0, 0);
  return wallToMoment(wall).toISOString();
};

const CUSTOMERS = [
  { id: 'sample-c1', name: 'Northgate Electronics', overdue: 3, today: 12, later: 6, delivered: 14 },
  { id: 'sample-c2', name: 'Maple Office Supply', overdue: 1, today: 9, later: 4, delivered: 11 },
  { id: 'sample-c3', name: 'Lakeshore Pharmacy', overdue: 0, today: 7, later: 2, delivered: 16 },
  { id: 'sample-c4', name: 'Harbour Furniture', overdue: 1, today: 2, later: 5, delivered: 3 },
];

const DRIVERS = [
  { id: 'sample-d1', name: 'Amir Khan', open: 12, lat: 43.589, lng: -79.6441 },
  { id: 'sample-d2', name: 'Sofia Moreau', open: 10, lat: 43.7315, lng: -79.7624 },
  { id: 'sample-d3', name: 'Daniel Reid', open: 9, lat: 43.6532, lng: -79.3832 },
  { id: 'sample-d4', name: 'Priya Nair', open: 7, lat: 43.8561, lng: -79.337 },
];

/** Most urgent first, as the server sends them. */
const UNASSIGNED: DashboardUnassignedOrder[] = [
  { id: 'sample-u1', orderNo: 'NGE-0412', clientReference: null, clientId: 'sample-c1', deliverBefore: dueAt(17, 1), senderName: 'Northgate Warehouse', senderCity: 'Mississauga', receiverName: 'Helen Carter', city: 'Brampton', qty: 2, weightLb: 38, cubic: 0.1821, instructions: 'Call before arrival', services: 'Tailgate' },
  { id: 'sample-u2', orderNo: 'HBF-0077', clientReference: null, clientId: 'sample-c4', deliverBefore: dueAt(18, 1), senderName: 'Harbour Showroom', senderCity: 'Toronto', receiverName: 'Marcus Lee', city: 'Oakville', qty: 1, weightLb: 145, cubic: 1.2743, instructions: 'Two people needed', services: 'Inside delivery, Tailgate' },
  { id: 'sample-u3', orderNo: 'LSP-0231', clientReference: 'RX-55018', clientId: 'sample-c3', deliverBefore: dueAt(13), senderName: 'Lakeshore Pharmacy', senderCity: 'Etobicoke', receiverName: 'Bayview Clinic', city: 'Toronto', qty: 4, weightLb: 12, cubic: 0.0566, instructions: 'Keep cool', services: null },
  { id: 'sample-u4', orderNo: 'NGE-0419', clientReference: 'PO-88120', clientId: 'sample-c1', deliverBefore: dueAt(15), senderName: 'Northgate Warehouse', senderCity: 'Mississauga', receiverName: 'Owen Grant', city: 'Vaughan', qty: 1, weightLb: 22, cubic: 0.0944, instructions: null, services: null },
  { id: 'sample-u5', orderNo: 'MOS-0158', clientReference: null, clientId: 'sample-c2', deliverBefore: dueAt(16), senderName: 'Maple Office Supply', senderCity: 'Markham', receiverName: 'Riverside School', city: 'Scarborough', qty: 10, weightLb: 210, cubic: 0.8495, instructions: 'Use the side door', services: null },
  { id: 'sample-u6', orderNo: 'LSP-0234', clientReference: null, clientId: 'sample-c3', deliverBefore: dueAt(17), senderName: 'Lakeshore Pharmacy', senderCity: 'Etobicoke', receiverName: 'Nadia Petrov', city: 'Mississauga', qty: 1, weightLb: 2, cubic: 0.0042, instructions: null, services: null },
  { id: 'sample-u7', orderNo: 'MOS-0161', clientReference: null, clientId: 'sample-c2', deliverBefore: dueAt(18), senderName: 'Maple Office Supply', senderCity: 'Markham', receiverName: 'Summit Law Office', city: 'Toronto', qty: 6, weightLb: 96, cubic: 0.3398, instructions: 'Reception, 4th floor', services: null },
  { id: 'sample-u8', orderNo: 'NGE-0425', clientReference: null, clientId: 'sample-c1', deliverBefore: dueAt(20), senderName: 'Northgate Warehouse', senderCity: 'Mississauga', receiverName: 'Grace Wilson', city: 'Milton', qty: 3, weightLb: 41, cubic: 0.2265, instructions: null, services: 'Signature required' },
];

const unassignedOf = ({ id, name }: { id: string; name: string }): DashboardUnassignedCustomer => {
  const rows = UNASSIGNED.filter((r) => r.clientId === id);
  const sum = (key: 'qty' | 'weightLb' | 'cubic') => rows.reduce((total, r) => total + r[key], 0);
  return { id, name, orders: rows.length, qty: sum('qty'), weightLb: sum('weightLb'), cubic: Number(sum('cubic').toFixed(4)) };
};

export const SAMPLE_DASHBOARD: DashboardDto = {
  day: today,
  byStatus: {
    UNASSIGNED: 14,
    ASSIGNED: 16,
    EN_ROUTE_TO_PICKUP: 4,
    AT_PICKUP: 2,
    PICKED_UP: 5,
    EN_ROUTE_TO_DELIVERY: 8,
    AT_DELIVERY: 3,
  },
  fresh: 6,
  customers: CUSTOMERS,
  drivers: DRIVERS.map(({ id, open }) => ({ id, open, onShift: true })),
  history: [
    { day: dayAgo(3), created: 38, completed: 31 },
    { day: dayAgo(2), created: 45, completed: 42 },
    { day: dayAgo(1), created: 41, completed: 46 },
    { day: today, created: 52, completed: 44 },
  ],
  failed: [
    { id: 'sample-f1', orderNo: 'MOS-0149', clientReference: null, receiverName: 'Peter Novak', city: 'North York', line1: '55 Finch Avenue West', at: minutesAgo(48) },
    { id: 'sample-f2', orderNo: 'NGE-0398', clientReference: 'PO-87903', receiverName: 'Laura Simmons', city: 'Brampton', line1: '18 Queen Street East', at: minutesAgo(190) },
    { id: 'sample-f3', orderNo: 'HBF-0071', clientReference: null, receiverName: 'David Okafor', city: 'Mississauga', line1: '2200 Dundas Street East', at: minutesAgo(1_560) },
  ],
  lastDeliveries: [
    { id: 'sample-l1', orderNo: 'LSP-0229', clientReference: null, receiverName: 'Queen West Clinic', city: 'Toronto', driverId: 'sample-d3', driver: 'Daniel Reid', at: minutesAgo(6) },
    { id: 'sample-l2', orderNo: 'NGE-0407', clientReference: null, receiverName: 'Aisha Rahman', city: 'Mississauga', driverId: 'sample-d1', driver: 'Amir Khan', at: minutesAgo(24) },
    { id: 'sample-l3', orderNo: 'MOS-0155', clientReference: null, receiverName: 'Unionville Library', city: 'Markham', driverId: 'sample-d4', driver: 'Priya Nair', at: minutesAgo(52) },
    { id: 'sample-l4', orderNo: 'NGE-0401', clientReference: 'PO-87951', receiverName: 'Tom Becker', city: 'Brampton', driverId: 'sample-d2', driver: 'Sofia Moreau', at: minutesAgo(135) },
  ],
  unassigned: {
    customers: CUSTOMERS.map(unassignedOf).sort((a, b) => b.orders - a.orders || a.name.localeCompare(b.name)),
    rows: UNASSIGNED,
  },
  positions: DRIVERS.map((d, i) => ({
    driverId: d.id,
    name: d.name,
    lat: d.lat,
    lng: d.lng,
    accuracyM: 12,
    speedMps: null,
    headingDeg: null,
    recordedAt: minutesAgo([1, 3, 12, 40][i]),
    mapColorIndex: i,
  })),
};
