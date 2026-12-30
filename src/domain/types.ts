/**
 * The Task view-model — the denormalized shape every component renders.
 * It mirrors the approved prototype's flat "task" object. When the backend is
 * wired, `domain/mappers.ts` will translate the normalized Consignment (+ details,
 * items, services, tracking events) into / out of this shape. Components never see
 * the raw API shape — only this.
 */
import type { TaskStatus } from './status';

/**
 * `Pickup & Delivery` is the only type the form now offers — every job in this
 * system is a collection followed by a drop, which the eight-step lifecycle
 * spells out. The other two remain in the union because rows created before the
 * change still carry them and must still render.
 */
export type TaskType = 'Delivery' | 'Pickup' | 'Pickup & Delivery';
export type TaskPriority = 'Normal' | 'High' | 'Low';

/**
 * One consignment line, mirroring the API's item shape. Optional figures are
 * `null` when the operator left them blank — never 0, because "no weight given"
 * and "weighs nothing" are different facts and the table shows them differently.
 */
export interface TaskItem {
  id: string;
  /** The client's line reference. No longer typed in the UI; kept so an item that has one round-trips. Empty when none. */
  barcode: string;
  description: string;
  qty: number;
  /** Weight of the whole line in pounds, as typed. Not per unit. */
  weightLb: number | null;
  /** Outer dimensions in inches. */
  lengthIn: number | null;
  widthIn: number | null;
  heightIn: number | null;
  /**
   * Cubic metres, derived from the three dimensions (`derive.cubicOf`) and
   * null until all three are present. Display only; never sent to the API.
   */
  cubic: number | null;
}

export interface HistoryEvent {
  icon: 'pin' | 'note' | 'truck' | 'check' | 'user' | 'refresh' | 'x';
  text: string;
  time: string;
  who: string;
  /** The ISO moment it happened, for merging with other timelines. */
  at?: string;
}

export interface Task {
  id: string;
  /** System-assigned business id, e.g. DRZ-20260815-0001. Read-only. */
  orderNo: string;
  /** The client's own reference (a Daraz / TCS number). Operator-supplied. */
  externalId: string;
  type: TaskType;
  priority: TaskPriority;
  status: TaskStatus;

  /** Display name. Free-text search matches on this. */
  driver: string;
  /**
   * The driver's real id. Needed to fetch a GPS trail — resolving it by
   * matching names against the roster breaks the moment two drivers share one.
   */
  driverId: string;
  driverAssigned: boolean;

  /** The customer's id. Every order has one: there is no walk-in. */
  clientId: string;
  /** The customer's name (`client.name`), for display and search. */
  merchant: string;
  /** Service level row id, '' when none — the form and the payload speak in ids. */
  serviceLevelId: string;
  /** Service level name for display, '' when none. */
  serviceLevel: string;
  description: string;

  // Destination / recipient (the receiver snapshot).
  dest: string;
  /** Structured drop address — the API stores area/city/postcode separately. */
  destProvince: string;
  destCity: string;
  destPostcode: string;
  destNotes: string;
  recipient: string;
  recipientPhone: string;
  recipientEmail: string;
  /** Drop coordinates — from the address autocomplete or a dragged pin. */
  destLat: number | null;
  destLng: number | null;

  // Requester / dispatch (the sender snapshot).
  requester: string;
  requesterPhone: string;
  requesterEmail: string;
  /** Pickup coordinates. */
  dispatchLat: number | null;
  dispatchLng: number | null;
  dispatchAddress: string;
  /** Structured pickup address — the API stores area/city/postcode separately. */
  dispatchProvince: string;
  dispatchCity: string;
  dispatchPostcode: string;
  dispatchNotes: string;
  /**
   * Saved driving distance pickup pin → delivery pin (avoid tolls), in km.
   * Null until the server has measured it; absent on list rows. Optional so
   * existing Task literals still compile.
   */
  billableDistanceKm?: number | null;

  // Time window.
  /*
   * Four scheduling windows, all mandatory — the columns behind them are
   * NOT NULL. `*Full` is "2026-06-26 11:15 AM"; the bare field is the short
   * display, e.g. "Jun 26 11:15 AM".
   */
  pickupAfter: string;
  pickupBefore: string;
  deliverAfter: string;
  deliverBefore: string;
  pickupAfterFull: string;
  pickupBeforeFull: string;
  deliverAfterFull: string;
  deliverBeforeFull: string;
  createdTime: string;
  /** Total pieces across the order's items (the grid's Qty column). */
  qty: number;

  // Collections.
  items: TaskItem[];
  attachments: number;
  /** Additional Services / extra charges ticked on the form (client-side only). */
  additionalServices?: string[];
  history: HistoryEvent[];

  /**
   * Ops Log digest for the grid (internal notes, operators only). Present on
   * list rows only — the detail endpoint is driver-readable and never carries
   * notes. Retracted notes are not counted.
   */
  opsLog?: TaskOpsLog;

  /**
   * The stops that have a current proof. Proofs kept in history do not count, so
   * a Delivered order without 'DELIVERY' here was marked delivered by dispatch.
   * Undefined when the server did not say, which is not the same as "none".
   */
  proofLegs?: Array<'PICKUP' | 'DELIVERY'>;
  /**
   * When the goods were collected, null when they were not. Set without a proof
   * when dispatch marked the pickup by hand. Undefined when the server did not say.
   */
  pickedUpAt?: string | null;
  /** The invoice this order is on, null when none. Undefined when the server did not say. */
  invoiceNumber?: string | null;
  /** The unfinished route this order is on, null when none. List rows only, like `opsLog`. */
  route?: TaskRoute | null;
  /**
   * Driver messages in this order's chat that no operator has read yet: one count
   * for all operators. Undefined while order chat is switched off, and then no
   * screen shows a chat.
   */
  chatUnread?: number;

  /** Logged, and nobody has changed or assigned it since: the New tab. */
  isNew: boolean;
}

/** A route as an order's row names it. */
export interface TaskRoute {
  id: string;
  routeNo: number;
  /** The business day it was created, YYYY-MM-DD. */
  routeDate: string | null;
}

/** The per-row Ops Log summary carried by GET /api/consignments. */
export interface TaskOpsLog {
  /** Notes on the order, retracted ones excluded. */
  count: number;
  /** Notes flagged "needs action" that nobody has marked done yet. */
  openActions: number;
  /** The standing customer cancellation, if one is on file. */
  cancellation: { at: string; byName: string } | null;
  /** ISO moment of the newest note, null when there are none. */
  lastAt: string | null;
  lastByName: string | null;
}

export interface Driver {
  id: string;
  name: string;
  code: string;
  mobile: string;
}
