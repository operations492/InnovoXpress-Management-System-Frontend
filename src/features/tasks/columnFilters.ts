/**
 * What a cell of the orders table says, and the filter row under its headers.
 * The filters look at the loaded orders only, like the search box beside them.
 */
import { mainNumber, secondNumber } from '@/domain/format';
import { TASK_STATUSES, statusLabel } from '@/domain/status';
import type { Task } from '@/domain/types';

/** What is typed or picked under each column, by column key. Blank or missing: any. */
export type ColumnFilters = Record<string, string>;

export const NO_FILTERS: ColumnFilters = {};

export const NO_DRIVER = 'No driver';

/** "Jun 5 9:05 AM" → "Jun 05 09:05 AM": every date in a column is equally long. */
const even = (stamp: string) => stamp.replace(/\b\d\b/g, '0$&');

const CELL_TEXT: Record<string, (t: Task) => string> = {
  orderNo: mainNumber,
  ourNo: (t) => secondNumber(t) ?? '',
  merchant: (t) => t.merchant,
  status: (t) => t.status,
  priority: (t) => t.priority,
  serviceLevel: (t) => t.serviceLevel,
  createdTime: (t) => even(t.createdTime),
  destCity: (t) => t.destCity,
  qty: (t) => String(t.qty),
  driver: (t) => (t.driverAssigned && t.driver ? t.driver : NO_DRIVER),
  dest: (t) => t.dest,
  recipient: (t) => t.recipient,
  description: (t) => t.description,
  deliverBefore: (t) => even(t.deliverBefore),
  type: (t) => t.type,
  dispatchAddress: (t) => t.dispatchAddress,
  requester: (t) => t.requester,
  requesterPhone: (t) => t.requesterPhone,
  destNotes: (t) => t.destNotes,
  recipientPhone: (t) => t.recipientPhone,
  recipientEmail: (t) => t.recipientEmail,
  pickupAfter: (t) => even(t.pickupAfter),
  externalId: (t) => t.externalId,
  taskId: (t) => t.id,
};

export function cellText(t: Task, key: string): string {
  return CELL_TEXT[key]?.(t) ?? '';
}

/** Picked from a list, not typed. */
const LISTS = new Set(['status', 'priority', 'serviceLevel', 'driver']);

/** A list, a text box, or nothing under a column that no order fills. */
export function filterKind(key: string): 'list' | 'text' | null {
  if (LISTS.has(key)) return 'list';
  return key in CELL_TEXT ? 'text' : null;
}

/** What the list under a column offers: the values of these orders, and the one that is chosen. */
export function filterOptions(tasks: Task[], key: string, chosen = ''): { value: string; label: string }[] {
  const values = new Set(tasks.map((t) => cellText(t, key)));
  if (chosen) values.add(chosen);
  values.delete('');
  const order = key === 'status' ? [...TASK_STATUSES] : key === 'priority' ? ['High', 'Normal', 'Low'] : [NO_DRIVER];
  const rank = (v: string) => {
    const i = (order as string[]).indexOf(v);
    return i < 0 ? order.length : i;
  };
  return [...values]
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((value) => ({ value, label: key === 'status' ? statusLabel(value) : value }));
}

/** Whether an order passes the filters of the columns on screen. */
export function matchColumns(t: Task, filters: ColumnFilters, keys: string[]): boolean {
  return keys.every((key) => {
    const want = (filters[key] ?? '').trim();
    if (!want) return true;
    const has = cellText(t, key);
    if (filterKind(key) === 'list') return has === want;
    // Our number is found under its own header even where the first column already shows it,
    // and "6:16" finds "06:16".
    const also = key === 'ourNo' ? (t.orderNo ?? '') : key === 'createdTime' ? t.createdTime : '';
    return `${has}\n${also}`.toLowerCase().includes(want.toLowerCase());
  });
}
