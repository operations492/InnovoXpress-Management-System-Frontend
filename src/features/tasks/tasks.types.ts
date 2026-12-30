/** View-model types for the Tasks feature. The Task entity lives in domain/. */
export type { Task, TaskItem, HistoryEvent, Driver, TaskType, TaskPriority } from '@/domain/types';

export interface ColumnMeta {
  key: string;
  label: string;
  default: boolean;
  /** The header and the cells alike. Left unless said. */
  align?: 'center';
  width: number;
  /** On a screen narrower than 1440px: just enough for its longest value. */
  tight?: number;
}

/**
 * The full column registry — 10 default-visible + 18 hidden = 28. The prototype's
 * fixture-only columns (team, buildings, COD / fee, route seq, template, completion
 * notes, failure reason) are gone: nothing on the server fills them. Order here is
 * the default order; Table Settings can reorder. Keys match `Task` fields so the
 * client-side sort can read them directly; `ourNo` is the one that is worked out.
 *
 * Widths are shares: together the default ones fill a 1440px screen, and a wider
 * screen spreads the rest over all of them. On a narrower screen the first column
 * takes what the `tight` ones leave.
 */
export const COLUMNS: ColumnMeta[] = [
  // Default visible
  { key: 'orderNo', label: 'Consignment No', default: true, width: 200 },
  // Filled only for an order that goes by its External ID.
  { key: 'ourNo', label: 'Our No', default: true, width: 165, tight: 160 },
  { key: 'merchant', label: 'Merchant', default: true, width: 134, tight: 132 },
  { key: 'status', label: 'Status', default: true, width: 140, tight: 132, align: 'center' },
  // Beside Status so a HIGH job is read in the same glance as where it is.
  { key: 'priority', label: 'Priority', default: true, width: 78, tight: 77, align: 'center' },
  { key: 'serviceLevel', label: 'Service Level', default: true, width: 116, tight: 114 },
  { key: 'createdTime', label: 'Created Time', default: true, width: 122, tight: 121, align: 'center' },
  { key: 'destCity', label: 'Destination City', default: true, width: 139, tight: 134 },
  { key: 'qty', label: 'Qty', default: true, width: 52, tight: 50, align: 'center' },
  { key: 'driver', label: 'Driver', default: true, width: 122, tight: 118 },
  // Default hidden
  { key: 'dest', label: 'Destination Address', default: false, width: 240 },
  { key: 'recipient', label: 'Recipient', default: false, width: 150 },
  { key: 'description', label: 'Operator Notes', default: false, width: 200 },
  { key: 'deliverBefore', label: 'Deliver before', default: false, width: 150 },
  { key: 'type', label: 'Type', default: false, width: 100 },
  { key: 'dispatchAddress', label: 'Dispatch Address', default: false, width: 220 },
  { key: 'requester', label: 'Requester', default: false, width: 150 },
  { key: 'requesterPhone', label: "Requester's Phone", default: false, width: 150 },
  { key: 'destNotes', label: 'Destination Notes', default: false, width: 200 },
  { key: 'recipientPhone', label: "Recipient's Phone", default: false, width: 150 },
  { key: 'recipientEmail', label: "Recipient's Email", default: false, width: 180 },
  { key: 'pickupAfter', label: 'Pickup after', default: false, width: 150 },
  { key: 'lastUpdated', label: 'Last Updated', default: false, width: 150 },
  { key: 'externalId', label: 'External ID', default: false, width: 120 },
  { key: 'taskId', label: 'Task ID', default: false, width: 130 },
  { key: 'completedTime', label: 'Completed Time', default: false, width: 150 },
  { key: 'receivedBy', label: 'Received by', default: false, width: 140 },
  { key: 'completionCoords', label: 'Completion Coordinates', default: false, width: 200 },
];

export const COLUMN_LABEL: Record<string, string> = Object.fromEntries(
  COLUMNS.map((c) => [c.key, c.label]),
);
