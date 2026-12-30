/**
 * Translation between the backend's normalised consignment and the flat `Task`
 * view-model the UI is built on.
 *
 * Two rules here are load-bearing and easy to get wrong:
 *
 * 1. The four `*Full` window stamps MUST be "YYYY-MM-DD h:mm AM/PM".
 *    `derive.matchDate` anchors a ^YYYY-MM-DD check for the date filter and runs
 *    a `h:mm AM/PM` regex for the time-of-day slider. A raw ISO string passes the
 *    first and silently disables the second.
 * 2. `items` and `history` must be arrays, never undefined — several modals
 *    call `.length` / `.map` on them without a guard.
 */
import type { ConsignmentDto, ItemDto, OpsLogRowSummaryDto, RouteRefDto, TimelineDto } from '@/lib/api';
import type { HistoryEvent, Task, TaskItem, TaskOpsLog, TaskPriority, TaskType } from './types';
import type { TaskStatus } from './status';
import type { TaskFormValues } from './schemas';
import { cubicOf } from './derive';
import { wallToMoment, zonedParts } from './businessTime';

/* ------------------------------------------------------------------ date/time */

// Every stamp below is read in the BUSINESS time zone, never the browser's: an
// operator in another zone must see the same "11:15 AM" the driver works to.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad2 = (n: number) => String(n).padStart(2, '0');

function clockOf(p: { hour: number; minute: number }): string {
  const minutes = p.minute;
  const ampm = p.hour >= 12 ? 'PM' : 'AM';
  const hour12 = p.hour % 12 || 12;
  return `${hour12}:${minutes < 10 ? `0${minutes}` : minutes} ${ampm}`;
}

/** "Jun 26 11:15 AM" — the compact form shown in table cells. */
export function shortStamp(iso: string | null): string {
  if (!iso) return '';
  if (Number.isNaN(new Date(iso).getTime())) return '';
  const p = zonedParts(iso);
  return `${MONTHS[p.month - 1]} ${p.day} ${clockOf(p)}`;
}

/** "2026-06-26 11:15 AM" — the form the date and time filters parse. */
export function fullStamp(iso: string | null): string {
  if (!iso) return '';
  if (Number.isNaN(new Date(iso).getTime())) return '';
  const p = zonedParts(iso);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${clockOf(p)}`;
}

/**
 * Back to an ISO instant for the API. Accepts what fullStamp produces — a
 * business wall clock — and passes a full ISO moment (Z or offset) through.
 */
export function toIsoOrUndefined(display: string): string | undefined {
  const v = display.trim();
  if (!v) return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return undefined;
  if (/T.*(Z|[+-]\d\d:?\d\d)$/.test(v)) return d.toISOString();
  return wallToMoment(d).toISOString();
}

/* -------------------------------------------------------------------- enums */

const taskTypeToUi = (v: string): TaskType =>
  v === 'PICKUP' ? 'Pickup' : v === 'PICKUP_AND_DELIVERY' ? 'Pickup & Delivery' : 'Delivery';

const taskTypeToWire = (v: TaskType) =>
  v === 'Pickup' ? 'PICKUP' : v === 'Pickup & Delivery' ? 'PICKUP_AND_DELIVERY' : 'DELIVERY';

const priorityToUi = (v: string): TaskPriority =>
  v === 'HIGH' ? 'High' : v === 'LOW' ? 'Low' : 'Normal';
const priorityToWire = (v: TaskPriority) => v.toUpperCase();

/* -------------------------------------------------------------------- items */

function itemToUi(dto: ItemDto): TaskItem {
  const dims = { lengthIn: dto.lengthIn, widthIn: dto.widthIn, heightIn: dto.heightIn };
  return {
    // The real database id. Carrying it through is what makes editing a keyed
    // diff rather than a delete-and-recreate of the whole item list.
    id: dto.id,
    barcode: dto.barcode ?? '',
    description: dto.description,
    qty: dto.qty,
    weightLb: dto.weightLb,
    ...dims,
    // The server derives cubic from the same three numbers with the same
    // formula; the local fallback only matters for a response that omits it.
    cubic: dto.cubic ?? cubicOf(dims),
  };
}

/** Omit a blank figure rather than sending null — the item schema is strict. */
const figure = <K extends string>(key: K, value: number | null) =>
  value === null ? {} : ({ [key]: value } as Record<K, number>);

function itemToWire(item: TaskItem) {
  return {
    // Only send ids that came from the server. A client-generated id would be
    // rejected as "does not belong to this consignment".
    ...(isServerId(item.id) ? { id: item.id } : {}),
    ...(item.barcode.trim() ? { barcode: item.barcode.trim() } : {}),
    description: item.description || 'Item',
    // The form now rejects anything below 1, so this is a floor for legacy rows
    // rather than a silent correction of what the operator typed.
    qty: Math.max(1, Math.round(item.qty || 1)),
    ...figure('weightLb', item.weightLb),
    ...figure('lengthIn', item.lengthIn),
    ...figure('widthIn', item.widthIn),
    ...figure('heightIn', item.heightIn),
    // `cubic` is deliberately absent: the API derives it and rejects it as input.
  };
}

/** Server ids are cuids (25 chars, leading 'c'); genId() makes 10 hex chars. */
function isServerId(id: string): boolean {
  return id.length > 16;
}

/* ------------------------------------------------------------------ timeline */

const ICON_BY_STATUS: Record<TaskStatus, HistoryEvent['icon']> = {
  UNASSIGNED: 'pin',
  ASSIGNED: 'user',
  EN_ROUTE_TO_PICKUP: 'truck',
  AT_PICKUP: 'pin',
  PICKED_UP: 'check',
  EN_ROUTE_TO_DELIVERY: 'truck',
  AT_DELIVERY: 'pin',
  DELIVERED: 'check',
  FAILED: 'x',
  CANCELLED: 'x',
};

function eventToUi(e: TimelineDto): HistoryEvent {
  const move = `${e.fromStatusLabel ?? 'Created'} → ${e.toStatusLabel}`;
  const base = {
    icon: ICON_BY_STATUS[e.toStatus as TaskStatus] ?? 'refresh',
    time: shortStamp(e.recordedAt),
    at: e.recordedAt,
  };

  if (e.isOverride) {
    // Set by dispatch. The note is only the reason, so the line has to say what
    // changed; and the driver on the event is whose job it is, not who moved it.
    const what = e.fromStatus === e.toStatus ? `Driver changed to ${e.driver?.name ?? 'none'}` : move;
    return { ...base, text: e.note ? `${what}: ${e.note}` : what, who: e.actorEmail ?? 'System' };
  }

  return { ...base, text: e.note ?? move, who: e.driver?.name ?? e.actorEmail ?? 'System' };
}

/* --------------------------------------------------------------------- rows */

/** The slim row shape returned by GET /api/consignments. */
export interface SummaryRow {
  id: string;
  orderNo: string;
  clientReference: string | null;
  /** Every order belongs to a real customer; there is no walk-in. */
  client: { id: string; name: string; code: string };
  driver: { id: string; name: string } | null;
  serviceLevel: { id: string; name: string } | null;
  status: string;
  statusLabel: string;
  priority: string;
  taskType: string;
  senderName: string;
  senderLine1: string;
  senderCity: string;
  senderProvince: string | null;
  senderLat: number | null;
  senderLng: number | null;
  receiverName: string;
  receiverLine1: string;
  receiverCity: string;
  receiverProvince: string | null;
  receiverLat: number | null;
  receiverLng: number | null;
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  generalNote: string | null;
  createdAt: string;
  itemCount: number;
  totalQty: number;
  totalWeightLb: number;
  totalCubic: number;
  /** Ops Log digest (internal notes). Optional so an older backend still maps. */
  opsLog?: OpsLogRowSummaryDto | null;
  /** Stops with a current proof. Optional so an older backend still maps. */
  proofLegs?: Array<'PICKUP' | 'DELIVERY'>;
  /** When the goods were collected, or null. Optional for the same reason. */
  pickedUpAt?: string | null;
  /** The invoice this order is on, or null. Optional for the same reason. */
  invoiceNumber?: string | null;
  /** The unfinished route this order is on, or null. Optional for the same reason. */
  route?: RouteRefDto | null;
  /** Nobody has changed or assigned it since it was logged. Optional for the same reason. */
  isNew?: boolean;
  /** Unread driver messages in the order's chat. Absent while order chat is switched off. */
  chatUnread?: number;
}

/** The row's Ops Log digest, or undefined when the server sent none. */
function opsLogToTask(src: OpsLogRowSummaryDto | null | undefined): TaskOpsLog | undefined {
  if (!src) return undefined;
  return {
    count: src.count ?? 0,
    openActions: src.openActions ?? 0,
    cancellation: src.cancellation
      ? { at: src.cancellation.at, byName: src.cancellation.byName }
      : null,
    lastAt: src.lastAt ?? null,
    lastByName: src.lastByName ?? null,
  };
}

/** Fields shared by the grid row and the full record. */
function baseTask(src: {
  id: string;
  orderNo: string;
  clientReference: string | null;
  client: { id: string; name: string };
  serviceLevel: { id: string; name: string } | null;
  driverName: string | null;
  driverId: string | null;
  status: string;
  priority: string;
  taskType: string;
  generalNote: string | null;
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  createdAt: string;
  isNew?: boolean;
}): Omit<
  Task,
  | 'dest' | 'destProvince' | 'destCity' | 'destPostcode' | 'destNotes'
  | 'destLat' | 'destLng'
  | 'recipient' | 'recipientPhone' | 'recipientEmail'
  | 'requester' | 'requesterPhone' | 'requesterEmail'
  | 'dispatchAddress' | 'dispatchProvince' | 'dispatchCity'
  | 'dispatchPostcode' | 'dispatchNotes'
  | 'dispatchLat' | 'dispatchLng'
  | 'items' | 'history' | 'qty'
> {
  return {
    id: src.id,
    orderNo: src.orderNo,
    // The CLIENT's own reference, and nothing else. Falling back to orderNo here
    // would make an edit save the order number back as the client's reference.
    externalId: src.clientReference ?? '',
    type: taskTypeToUi(src.taskType),
    priority: priorityToUi(src.priority),
    status: src.status as TaskStatus,
    driver: src.driverName ?? '',
    driverId: src.driverId ?? '',
    driverAssigned: !!src.driverName,
    clientId: src.client.id,
    merchant: src.client.name,
    serviceLevelId: src.serviceLevel?.id ?? '',
    serviceLevel: src.serviceLevel?.name ?? '',
    description: src.generalNote ?? '',
    pickupAfter: shortStamp(src.pickupAfter),
    pickupBefore: shortStamp(src.pickupBefore),
    deliverAfter: shortStamp(src.deliverAfter),
    deliverBefore: shortStamp(src.deliverBefore),
    pickupAfterFull: fullStamp(src.pickupAfter),
    pickupBeforeFull: fullStamp(src.pickupBefore),
    deliverAfterFull: fullStamp(src.deliverAfter),
    deliverBeforeFull: fullStamp(src.deliverBefore),
    createdTime: shortStamp(src.createdAt),
    attachments: 0,
    // Empty here and filled in by `detailToTask`: the grid row carries only a
    // count of these, because pulling every name for every row would cost a
    // join per page to render "2".
    additionalServices: [],
    // An older backend does not say, and then every unassigned order counts as new.
    isNew: src.isNew ?? src.status === 'UNASSIGNED',
  };
}

export function summaryToTask(row: SummaryRow): Task {
  return {
    ...baseTask({
      id: row.id,
      orderNo: row.orderNo,
      clientReference: row.clientReference,
      client: row.client,
      serviceLevel: row.serviceLevel,
      driverName: row.driver?.name ?? null,
      driverId: row.driver?.id ?? null,
      status: row.status,
      priority: row.priority,
      taskType: row.taskType,
      generalNote: row.generalNote,
      pickupAfter: row.pickupAfter,
      pickupBefore: row.pickupBefore,
      deliverAfter: row.deliverAfter,
      deliverBefore: row.deliverBefore,
      createdAt: row.createdAt,
      isNew: row.isNew,
    }),
    dest: row.receiverLine1,
    destProvince: row.receiverProvince ?? '',
    destCity: row.receiverCity,
    destPostcode: '',
    destNotes: '',
    destLat: row.receiverLat,
    destLng: row.receiverLng,
    recipient: row.receiverName,
    recipientPhone: '',
    recipientEmail: '',
    requester: row.senderName,
    requesterPhone: '',
    requesterEmail: '',
    dispatchAddress: row.senderLine1,
    dispatchProvince: row.senderProvince ?? '',
    dispatchCity: row.senderCity,
    dispatchPostcode: '',
    dispatchNotes: '',
    dispatchLat: row.senderLat,
    dispatchLng: row.senderLng,
    // The list endpoint does not carry these; the detail query fills them in.
    items: [],
    history: [],
    qty: row.totalQty,
    opsLog: opsLogToTask(row.opsLog),
    proofLegs: row.proofLegs,
    pickedUpAt: row.pickedUpAt,
    invoiceNumber: row.invoiceNumber,
    route: row.route,
    chatUnread: row.chatUnread,
  };
}

export function detailToTask(dto: ConsignmentDto): Task {
  return {
    ...baseTask({
      id: dto.id,
      orderNo: dto.orderNo,
      clientReference: dto.clientReference,
      client: dto.client,
      serviceLevel: dto.serviceLevel,
      driverName: dto.driver?.name ?? null,
      driverId: dto.driver?.id ?? null,
      status: dto.status,
      priority: dto.priority,
      taskType: dto.taskType,
      generalNote: dto.generalNote,
      pickupAfter: dto.pickupAfter,
      pickupBefore: dto.pickupBefore,
      deliverAfter: dto.deliverAfter,
      deliverBefore: dto.deliverBefore,
      createdAt: dto.createdAt,
    }),
    dest: dto.receiver.line1,
    destProvince: dto.receiver.province ?? '',
    destCity: dto.receiver.city,
    destPostcode: dto.receiver.postcode ?? '',
    destNotes: dto.receiver.notes ?? '',
    destLat: dto.receiver.lat ?? null,
    destLng: dto.receiver.lng ?? null,
    recipient: dto.receiver.name,
    recipientPhone: dto.receiver.phone ?? '',
    recipientEmail: dto.receiver.email ?? '',
    requester: dto.sender.name,
    requesterPhone: dto.sender.phone ?? '',
    requesterEmail: dto.sender.email ?? '',
    dispatchAddress: dto.sender.line1,
    dispatchProvince: dto.sender.province ?? '',
    dispatchCity: dto.sender.city,
    dispatchPostcode: dto.sender.postcode ?? '',
    dispatchNotes: dto.sender.instructions ?? '',
    dispatchLat: dto.sender.lat ?? null,
    dispatchLng: dto.sender.lng ?? null,
    billableDistanceKm: dto.billableDistanceKm ?? null,
    // Ids, not names: this is what the API round-trips, and the form's picker
    // resolves them to labels against the customer's own list.
    additionalServices: (dto.additionalServices ?? []).map((s) => s.id),
    items: dto.items.map(itemToUi),
    history: dto.timeline.map(eventToUi),
    qty: dto.items.reduce((sum, it) => sum + it.qty, 0),
    // The detail carries the current proofs themselves, not a separate list.
    proofLegs: dto.proofs?.map((p) => p.leg as 'PICKUP' | 'DELIVERY'),
    pickedUpAt: dto.pickedUpAt,
    invoiceNumber: dto.invoiceNumber,
    chatUnread: dto.chatUnread,
  };
}

/* ------------------------------------------------------------------ outbound */

export class MappingError extends Error {}

/**
 * Build the create/update payload.
 *
 * The customer travels as its id, always — on create and on update alike, so
 * changing the picker moves the order. There is no walk-in and no typed name:
 * an order with no customer is refused here rather than sent to be refused by
 * the server (the form already blocks it; this is the last guard).
 */
export function toConsignmentPayload(values: TaskFormValues, items: TaskItem[]) {
  const clientId = values.clientId.trim();
  if (!clientId) throw new MappingError('Pick a customer for this order.');

  const payload: Record<string, unknown> = {
    clientId,
    taskType: taskTypeToWire(values.taskType),
    priority: priorityToWire(values.priority),
    sender: {
      name: values.requester.trim(),
      ...(values.requesterPhone.trim() ? { phone: values.requesterPhone.trim() } : {}),
      ...(values.requesterEmail.trim() ? { email: values.requesterEmail.trim() } : {}),
      line1: values.dispatchAddress.trim(),
      ...(values.dispatchProvince.trim() ? { province: values.dispatchProvince.trim() } : {}),
      city: values.dispatchCity.trim(),
      ...(values.dispatchPostcode.trim() ? { postcode: values.dispatchPostcode.trim() } : {}),
      ...(values.dispatchNotes.trim() ? { instructions: values.dispatchNotes.trim() } : {}),
      // Conditional spread like every other optional key — the API schemas are
      // strict, so sending `lat: undefined` would be a 400.
      ...(values.dispatchLat !== null ? { lat: values.dispatchLat } : {}),
      ...(values.dispatchLng !== null ? { lng: values.dispatchLng } : {}),
    },
    receiver: {
      name: values.recipient.trim(),
      ...(values.recipientPhone.trim() ? { phone: values.recipientPhone.trim() } : {}),
      ...(values.recipientEmail.trim() ? { email: values.recipientEmail.trim() } : {}),
      line1: values.dest.trim(),
      ...(values.destProvince.trim() ? { province: values.destProvince.trim() } : {}),
      city: values.destCity.trim(),
      ...(values.destPostcode.trim() ? { postcode: values.destPostcode.trim() } : {}),
      ...(values.destNotes.trim() ? { notes: values.destNotes.trim() } : {}),
      ...(values.destLat !== null ? { lat: values.destLat } : {}),
      ...(values.destLng !== null ? { lng: values.destLng } : {}),
    },
  };

  // Omit `items` entirely when the editor holds none, rather than sending an
  // empty array. On update the API reads a missing `items` as "leave them
  // alone", whereas `[]` fails its at-least-one rule and rejects the whole save
  // — which is what a plain edit (say, switching Delivery to Pickup) used to do.
  if (items.length > 0) payload.items = items.map(itemToWire);

  if (values.externalId.trim()) payload.clientReference = values.externalId.trim();
  if (values.description.trim()) payload.generalNote = values.description.trim();

  // Only ever an id the API can validate. An empty choice is omitted rather
  // than sent as null: create rejects null, and on update "omitted" means
  // "leave as is", which is the safe reading of a select nobody touched.
  if (values.serviceLevelId) payload.serviceLevelId = values.serviceLevelId;

  // Sent unconditionally, unlike the service level: the tick-list is read and
  // saved whole, so an empty array is a real answer ("none") and omitting it
  // would make unticking the last charge impossible.
  payload.additionalServiceIds = values.additionalServices;

  const pickupAfter = toIsoOrUndefined(values.pickupAfter);
  const pickupBefore = toIsoOrUndefined(values.pickupBefore);
  const deliverAfter = toIsoOrUndefined(values.deliverAfter);
  const deliverBefore = toIsoOrUndefined(values.deliverBefore);
  // All four are mandatory server-side, so they are sent unconditionally. The
  // guard is only against an unparseable stamp, which the picker cannot produce.
  if (pickupAfter) payload.pickupAfter = pickupAfter;
  if (pickupBefore) payload.pickupBefore = pickupBefore;
  if (deliverAfter) payload.deliverAfter = deliverAfter;
  if (deliverBefore) payload.deliverBefore = deliverBefore;

  return payload;
}
