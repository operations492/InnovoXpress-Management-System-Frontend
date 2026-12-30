/**
 * The consignment lifecycle — the backend's vocabulary, verbatim.
 *
 * Values are the wire format (SCREAMING_SNAKE) so what you read in the UI, in a
 * URL and in the database are the same string. Pretty text comes from
 * STATUS_META[...].label.
 *
 * Eight of the ten are steps on a path, and a driver only ever moves forward
 * along it. Each edge is guarded by the mechanism allowed to traverse it:
 *   ASSIGNMENT — attaching or detaching a driver
 *   MANUAL     — a dispatcher/driver moving the job along
 *   POD        — completed only by uploading proof of delivery
 *
 * FAILED and CANCELLED are not steps: the job ended without a delivery.
 *
 * Dispatch is not held to the path. Change status can set any of the ten at any
 * time, with a reason (POST /api/consignments/override-status), so a Picked Up
 * or Delivered order does not always have a proof behind it.
 */
export const TASK_STATUSES = [
  'UNASSIGNED',
  'ASSIGNED',
  'EN_ROUTE_TO_PICKUP',
  'AT_PICKUP',
  'PICKED_UP',
  'EN_ROUTE_TO_DELIVERY',
  'AT_DELIVERY',
  'DELIVERED',
  'FAILED',
  'CANCELLED',
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

/** All ten, in lifecycle order: what Change status offers. */
export const ALL_STATUSES: readonly TaskStatus[] = TASK_STATUSES;

/**
 * Work still to be done. This is what "not Delivered" used to mean, and it no
 * longer does: a failed or cancelled order is not delivered either.
 */
export const OPEN_STATUSES: readonly TaskStatus[] = [
  'UNASSIGNED',
  'ASSIGNED',
  'EN_ROUTE_TO_PICKUP',
  'AT_PICKUP',
  'PICKED_UP',
  'EN_ROUTE_TO_DELIVERY',
  'AT_DELIVERY',
];

/** The path itself, in order. FAILED and CANCELLED are not steps on it. */
const STEPS: readonly TaskStatus[] = [...OPEN_STATUSES, 'DELIVERED'];

export type Gate = 'ASSIGNMENT' | 'MANUAL' | 'POD';

export interface StatusMeta {
  label: string;
  description: string;
  colorVar: string;
  /** How the ordinary flow reaches this status. Null: only dispatch sets it. */
  gate: Gate | null;
}

export const STATUS_META: Record<TaskStatus, StatusMeta> = {
  UNASSIGNED: {
    label: 'Unassigned',
    description: 'Logged and waiting for a driver.',
    colorVar: 'var(--status-neutral)',
    gate: 'ASSIGNMENT',
  },
  ASSIGNED: {
    label: 'Assigned',
    description: 'A driver is attached but the run has not started.',
    colorVar: 'var(--status-info)',
    gate: 'ASSIGNMENT',
  },
  EN_ROUTE_TO_PICKUP: {
    label: 'En Route to Pickup',
    description: 'Driver is on the way to the sender.',
    colorVar: 'var(--status-en-route)',
    gate: 'MANUAL',
  },
  AT_PICKUP: {
    label: 'At Pickup',
    description: 'Driver has arrived at the sender.',
    colorVar: 'var(--status-arrived)',
    gate: 'MANUAL',
  },
  PICKED_UP: {
    label: 'Picked Up',
    description: 'The driver has the goods on board.',
    colorVar: 'var(--status-collected)',
    gate: 'POD',
  },
  EN_ROUTE_TO_DELIVERY: {
    label: 'En Route to Delivery',
    description: 'Driver is on the way to the receiver.',
    colorVar: 'var(--status-en-route)',
    gate: 'MANUAL',
  },
  AT_DELIVERY: {
    label: 'At Delivery',
    description: 'Driver has arrived at the receiver.',
    colorVar: 'var(--status-arrived)',
    gate: 'MANUAL',
  },
  DELIVERED: {
    label: 'Delivered',
    description: 'Handed over to the receiver. Job complete.',
    colorVar: 'var(--status-success)',
    gate: 'POD',
  },
  FAILED: {
    label: 'Failed',
    description: 'The job could not be completed.',
    colorVar: 'var(--status-danger)',
    gate: null,
  },
  CANCELLED: {
    label: 'Cancelled',
    description: 'The job was called off.',
    colorVar: 'var(--status-cancelled)',
    gate: null,
  },
};

export function statusLabel(status: TaskStatus | string): string {
  return STATUS_META[status as TaskStatus]?.label ?? status;
}

export function statusColorVar(status: TaskStatus | string): string {
  return STATUS_META[status as TaskStatus]?.colorVar ?? 'var(--status-neutral)';
}

export function isTaskStatus(v: string): v is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(v);
}

/* ----------------------------------------------------------------- questions */

// These take a plain string because map pins and alerts carry the raw wire value.

export function isOpenStatus(status: TaskStatus | string): boolean {
  return (OPEN_STATUSES as readonly string[]).includes(status);
}

/** Ended without a delivery. The driver, if any, is kept for the record. */
export function isClosedOff(status: TaskStatus | string): boolean {
  return status === 'FAILED' || status === 'CANCELLED';
}

/** How far along the path a status is; -1 for FAILED and CANCELLED. */
export function stepOf(status: TaskStatus | string): number {
  return (STEPS as readonly string[]).indexOf(status);
}

/**
 * Whether an order in this status must have a driver: every step after
 * Unassigned. A failed or cancelled order may have one or none.
 */
export function needsDriver(status: TaskStatus | string): boolean {
  return stepOf(status) > 0;
}

/**
 * An order can be edited at any status. Once the run has started the edit
 * contradicts something that really happened, so the server asks why.
 */
export function needsEditReason(status: TaskStatus | string): boolean {
  return status !== 'UNASSIGNED' && status !== 'ASSIGNED';
}

/* ------------------------------------------------------------------ transitions */

/**
 * The ordinary path, for drivers and dispatch alike. Mirrors
 * backend/src/constants/statusFlow.ts. Kept as data rather than a set of
 * conditionals so the UI can never offer an edge the server will reject.
 */
export const TRANSITIONS: Record<TaskStatus, Partial<Record<TaskStatus, Gate>>> = {
  UNASSIGNED: { ASSIGNED: 'ASSIGNMENT' },
  ASSIGNED: { UNASSIGNED: 'ASSIGNMENT', EN_ROUTE_TO_PICKUP: 'MANUAL' },
  EN_ROUTE_TO_PICKUP: { AT_PICKUP: 'MANUAL' },
  AT_PICKUP: { PICKED_UP: 'POD' },
  PICKED_UP: { EN_ROUTE_TO_DELIVERY: 'MANUAL' },
  EN_ROUTE_TO_DELIVERY: { AT_DELIVERY: 'MANUAL' },
  AT_DELIVERY: { DELIVERED: 'POD' },
  DELIVERED: {},
  FAILED: {},
  CANCELLED: {},
};

export function canTransition(from: TaskStatus, to: TaskStatus, via: Gate): boolean {
  return TRANSITIONS[from]?.[to] === via;
}

/**
 * What a plain status change (PATCH /status) may set, given where the order is
 * now. Change status by dispatch is not limited to this; it offers ALL_STATUSES.
 *
 * Signature changed from (driverAssigned: boolean): the rule is about the
 * current state, not the driver. Returns at most one option, because the chain
 * is linear — the UI still renders it as a list so the modal shape is unchanged.
 */
export function changeStatusOptions(current: TaskStatus): TaskStatus[] {
  const edges = TRANSITIONS[current] ?? {};
  return (Object.keys(edges) as TaskStatus[]).filter((to) => edges[to] === 'MANUAL');
}

/** Terminal: nothing on the ordinary path follows DELIVERED, FAILED or CANCELLED. */
export function isTerminal(status: TaskStatus): boolean {
  return Object.keys(TRANSITIONS[status] ?? {}).length === 0;
}

/**
 * A driver can be given or swapped only before the run starts — the same rule the
 * server enforces in assignDriver, which refuses every later status.
 *
 * CANCELLED is let through on purpose: the server refuses it with
 * CANCELLATION_ON_FILE, and that answer is what opens "Reinstate & assign".
 */
export function canAssignDriver(status: TaskStatus): boolean {
  return status === 'UNASSIGNED' || status === 'ASSIGNED' || status === 'CANCELLED';
}

/* ------------------------------------------------------------------------ tabs */

/*
 * Active, Completed, Failed and Cancelled split the orders between them: every order
 * is in exactly one. New is a second look at some of the Active ones, those nobody has
 * touched since they were logged. Search asks the server instead of the loaded list.
 */
export const TASK_TABS = ['active', 'completed', 'failed', 'new', 'cancelled', 'search'] as const;
export type TaskTab = (typeof TASK_TABS)[number];

export const TAB_LABELS: Record<TaskTab, string> = {
  active: 'Active',
  completed: 'Completed',
  failed: 'Failed',
  new: 'New',
  cancelled: 'Cancelled',
  search: 'Search',
};

/** The statuses a tab can show, which are also the ones its Status filter offers. */
export const TAB_STATUSES: Record<TaskTab, readonly TaskStatus[]> = {
  active: OPEN_STATUSES,
  completed: ['DELIVERED'],
  failed: ['FAILED'],
  new: ['UNASSIGNED'],
  cancelled: ['CANCELLED'],
  search: TASK_STATUSES,
};

export function isTaskTab(v: string): v is TaskTab {
  return (TASK_TABS as readonly string[]).includes(v);
}

/* --------------------------------------------------------------- filter facets */

export const FILTER_STATUS_KEYS: TaskStatus[] = [...TASK_STATUSES];

export const FILTER_STATUS_LABELS: Record<TaskStatus, string> = TASK_STATUSES.reduce(
  (acc, s) => {
    acc[s] = STATUS_META[s].label;
    return acc;
  },
  {} as Record<TaskStatus, string>,
);
