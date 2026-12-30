import { describe, it, expect } from 'vitest';
import {
  ALL_STATUSES,
  FILTER_STATUS_KEYS,
  FILTER_STATUS_LABELS,
  OPEN_STATUSES,
  TASK_STATUSES,
  STATUS_META,
  TAB_LABELS,
  TAB_STATUSES,
  TASK_TABS,
  canAssignDriver,
  canTransition,
  changeStatusOptions,
  isClosedOff,
  isOpenStatus,
  isTaskStatus,
  isTaskTab,
  isTerminal,
  needsDriver,
  needsEditReason,
  statusColorVar,
  statusLabel,
  stepOf,
} from '../status';
import { detailToTask, summaryToTask, type SummaryRow } from '../mappers';
import type { ConsignmentDto, TimelineDto } from '@/lib/api';

describe('status metadata', () => {
  it('has an entry for every status', () => {
    // The guard against the crash that used to take the whole Tasks route down:
    // SearchPanel builds its option list from these at module scope.
    for (const s of TASK_STATUSES) {
      expect(STATUS_META[s]).toBeDefined();
      expect(STATUS_META[s].label).toBeTruthy();
      expect(STATUS_META[s].colorVar).toMatch(/^var\(--/);
    }
  });

  it('recognises its own values and rejects the old ones', () => {
    expect(isTaskStatus('AT_PICKUP')).toBe(true);
    expect(isTaskStatus('processed')).toBe(false);
    expect(isTaskStatus('cancelled')).toBe(false);
  });

  it('knows Failed and Cancelled, with their own colours', () => {
    expect(isTaskStatus('FAILED')).toBe(true);
    expect(isTaskStatus('CANCELLED')).toBe(true);
    expect(statusLabel('FAILED')).toBe('Failed');
    expect(statusLabel('CANCELLED')).toBe('Cancelled');

    // The two sit beside Delivered in the map's Completed list, where colour is
    // the only difference, and beside Unassigned in the table.
    for (const s of ['FAILED', 'CANCELLED'] as const) {
      const others = TASK_STATUSES.filter((o) => o !== s).map(statusColorVar);
      expect(others).not.toContain(statusColorVar(s));
    }
  });

  it('claims no photo or signature: dispatch can set these without a proof', () => {
    for (const s of ['PICKED_UP', 'DELIVERED'] as const) {
      expect(STATUS_META[s].description).not.toMatch(/photo|signature|proof/i);
    }
  });
});

describe('the shared questions about a status', () => {
  it('lists all ten in lifecycle order, and offers all ten as filters', () => {
    expect(ALL_STATUSES).toEqual([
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
    ]);
    expect(FILTER_STATUS_KEYS).toEqual(ALL_STATUSES);
    expect(ALL_STATUSES.map((s) => FILTER_STATUS_LABELS[s])).toEqual(ALL_STATUSES.map(statusLabel));
  });

  it('every status is open, delivered or closed off - never two of them', () => {
    expect(OPEN_STATUSES).toHaveLength(7);
    for (const s of ALL_STATUSES) {
      const is = [isOpenStatus(s), s === 'DELIVERED', isClosedOff(s)];
      expect(is.filter(Boolean)).toHaveLength(1);
    }
    expect(isOpenStatus('FAILED')).toBe(false);
    expect(isOpenStatus('CANCELLED')).toBe(false);
  });

  it('counts the steps, and puts Failed and Cancelled off the path', () => {
    expect(stepOf('UNASSIGNED')).toBe(0);
    expect(stepOf('PICKED_UP')).toBe(4);
    expect(stepOf('DELIVERED')).toBe(7);
    expect(stepOf('FAILED')).toBe(-1);
    expect(stepOf('CANCELLED')).toBe(-1);
  });

  it('needs a driver from Assigned to Delivered, and for nothing else', () => {
    expect(ALL_STATUSES.filter(needsDriver)).toEqual([
      'ASSIGNED',
      'EN_ROUTE_TO_PICKUP',
      'AT_PICKUP',
      'PICKED_UP',
      'EN_ROUTE_TO_DELIVERY',
      'AT_DELIVERY',
      'DELIVERED',
    ]);
  });

  it('locks the assign picker once started, but lets Cancelled reach the server', () => {
    // The server's CANCELLATION_ON_FILE answer is what opens Reinstate & assign.
    expect(ALL_STATUSES.filter(canAssignDriver)).toEqual(['UNASSIGNED', 'ASSIGNED', 'CANCELLED']);
  });

  it('does not take a status it has never heard of for an open or closed one', () => {
    expect(isOpenStatus('ON_HOLD')).toBe(false);
    expect(isClosedOff('ON_HOLD')).toBe(false);
    expect(needsDriver('ON_HOLD')).toBe(false);
    expect(stepOf('ON_HOLD')).toBe(-1);
  });
});

describe('transitions', () => {
  it('walks the happy path with the right gate', () => {
    expect(canTransition('UNASSIGNED', 'ASSIGNED', 'ASSIGNMENT')).toBe(true);
    expect(canTransition('ASSIGNED', 'EN_ROUTE_TO_PICKUP', 'MANUAL')).toBe(true);
    expect(canTransition('EN_ROUTE_TO_PICKUP', 'AT_PICKUP', 'MANUAL')).toBe(true);
    expect(canTransition('AT_PICKUP', 'PICKED_UP', 'POD')).toBe(true);
    expect(canTransition('PICKED_UP', 'EN_ROUTE_TO_DELIVERY', 'MANUAL')).toBe(true);
    expect(canTransition('EN_ROUTE_TO_DELIVERY', 'AT_DELIVERY', 'MANUAL')).toBe(true);
    expect(canTransition('AT_DELIVERY', 'DELIVERED', 'POD')).toBe(true);
  });

  it('refuses the right edge through the wrong gate', () => {
    expect(canTransition('AT_PICKUP', 'PICKED_UP', 'MANUAL')).toBe(false);
    expect(canTransition('AT_DELIVERY', 'DELIVERED', 'MANUAL')).toBe(false);
  });

  it('treats DELIVERED, FAILED and CANCELLED as terminal, and nothing else', () => {
    expect(ALL_STATUSES.filter(isTerminal)).toEqual(['DELIVERED', 'FAILED', 'CANCELLED']);
  });

  it('has no ordinary way into Failed or Cancelled: only dispatch sets them', () => {
    for (const from of ALL_STATUSES) {
      for (const via of ['ASSIGNMENT', 'MANUAL', 'POD'] as const) {
        expect(canTransition(from, 'FAILED', via)).toBe(false);
        expect(canTransition(from, 'CANCELLED', via)).toBe(false);
      }
    }
  });
});

// The ordinary path only (PATCH /status). Change status by dispatch offers all ten.
describe('changeStatusOptions', () => {
  it('never offers a status that needs proof of delivery', () => {
    for (const s of TASK_STATUSES) {
      const opts = changeStatusOptions(s);
      expect(opts).not.toContain('PICKED_UP');
      expect(opts).not.toContain('DELIVERED');
    }
  });

  it('never offers a status that belongs to driver assignment', () => {
    for (const s of TASK_STATUSES) {
      const opts = changeStatusOptions(s);
      expect(opts).not.toContain('ASSIGNED');
      expect(opts).not.toContain('UNASSIGNED');
    }
  });

  it('offers the next travelling step from an assigned order', () => {
    expect(changeStatusOptions('ASSIGNED')).toEqual(['EN_ROUTE_TO_PICKUP']);
    expect(changeStatusOptions('PICKED_UP')).toEqual(['EN_ROUTE_TO_DELIVERY']);
  });

  it('offers nothing where the next step needs proof, or where the job is done', () => {
    expect(changeStatusOptions('AT_PICKUP')).toEqual([]);
    expect(changeStatusOptions('AT_DELIVERY')).toEqual([]);
    expect(changeStatusOptions('DELIVERED')).toEqual([]);
    expect(changeStatusOptions('UNASSIGNED')).toEqual([]);
    expect(changeStatusOptions('FAILED')).toEqual([]);
    expect(changeStatusOptions('CANCELLED')).toEqual([]);
  });
});

describe('tabs', () => {
  it('are these six, in this order', () => {
    expect(TASK_TABS.map((t) => TAB_LABELS[t])).toEqual([
      'Active',
      'Completed',
      'Failed',
      'New',
      'Cancelled',
      'Search',
    ]);
    expect(isTaskTab('active')).toBe(true);
    expect(isTaskTab('all')).toBe(false);
    expect(isTaskTab('delivered')).toBe(false);
  });

  it('share every status out once between Active, Completed, Failed and Cancelled', () => {
    const shared = (['active', 'completed', 'failed', 'cancelled'] as const).flatMap((t) => TAB_STATUSES[t]);
    expect([...shared].sort()).toEqual([...ALL_STATUSES].sort());
  });
});

describe('editing', () => {
  // Plan, Problem 1, "Edit at any status": the old lock after Assigned is gone,
  // and what remains is that a started order asks why.
  it('asks for a reason once the order has started, whatever became of it', () => {
    expect(ALL_STATUSES.filter((s) => !needsEditReason(s))).toEqual(['UNASSIGNED', 'ASSIGNED']);
  });
});

describe('the status facts a task carries', () => {
  const at = '2026-08-29T15:00:00.000Z';

  const row = (over: Partial<SummaryRow> = {}): SummaryRow => ({
    id: 'c1',
    orderNo: 'DRZ-20260829-0001',
    clientReference: null,
    client: { id: 'cl1', name: 'Daraz', code: 'DRZ' },
    driver: { id: 'd1', name: 'Bilal' },
    serviceLevel: null,
    status: 'DELIVERED',
    statusLabel: 'Delivered',
    priority: 'NORMAL',
    taskType: 'DELIVERY',
    senderName: 'Daraz Hub',
    senderLine1: '1 Warehouse Way',
    senderCity: 'Mississauga',
    senderProvince: 'ON',
    senderLat: 43.6,
    senderLng: -79.6,
    receiverName: 'Sana',
    receiverLine1: '214 Bloor Street West',
    receiverCity: 'Toronto',
    receiverProvince: 'ON',
    receiverLat: 43.7,
    receiverLng: -79.4,
    pickupAfter: at,
    pickupBefore: at,
    deliverAfter: at,
    deliverBefore: at,
    generalNote: null,
    createdAt: at,
    itemCount: 1,
    totalQty: 1,
    totalWeightLb: 0,
    totalCubic: 0,
    ...over,
  });

  const event = (over: Partial<TimelineDto> & { isOverride?: boolean }): TimelineDto => ({
    id: 'e1',
    fromStatus: 'AT_PICKUP',
    toStatus: 'PICKED_UP',
    fromStatusLabel: 'At Pickup',
    toStatusLabel: 'Picked Up',
    driver: { id: 'd1', name: 'Bilal' },
    actorEmail: 'sara@example.com',
    note: null,
    recordedAt: at,
    ...over,
  });

  const detail = (over: Partial<ConsignmentDto> = {}): ConsignmentDto => {
    const party = { name: 'X', phone: null, email: null, line1: '1 St', city: 'Toronto' };
    return {
      ...row(),
      driver: { id: 'd1', name: 'Bilal', code: null, mobile: null },
      sender: party,
      receiver: party,
      items: [],
      proofs: [],
      timeline: [],
      additionalServices: [],
      ...over,
    } as unknown as ConsignmentDto;
  };

  it('carries the proof legs and the invoice of a list row', () => {
    const task = summaryToTask(row({ proofLegs: ['PICKUP'], invoiceNumber: 'INV-12' }));
    expect(task.proofLegs).toEqual(['PICKUP']);
    expect(task.invoiceNumber).toBe('INV-12');
  });

  it('keeps "the server did not say" apart from "none"', () => {
    // An older backend sends neither field. Reading that as "no proof" would
    // mark every delivered order in the table.
    expect(summaryToTask(row()).proofLegs).toBeUndefined();
    expect(summaryToTask(row()).invoiceNumber).toBeUndefined();
    expect(summaryToTask(row({ proofLegs: [], invoiceNumber: null }))).toMatchObject({
      proofLegs: [],
      invoiceNumber: null,
    });
  });

  it('carries the pickup time of a list row and of an opened order', () => {
    expect(summaryToTask(row({ pickedUpAt: at })).pickedUpAt).toBe(at);
    expect(summaryToTask(row()).pickedUpAt).toBeUndefined();
    expect(detailToTask(detail({ pickedUpAt: at })).pickedUpAt).toBe(at);
  });

  it('reads the legs of an opened order from its current proofs', () => {
    expect(detailToTask(detail()).proofLegs).toEqual([]);
    expect(
      detailToTask(
        detail({
          proofs: [
            { leg: 'PICKUP', capturedAt: at },
            { leg: 'DELIVERY', capturedAt: at },
          ],
        }),
      ).proofLegs,
    ).toEqual(['PICKUP', 'DELIVERY']);
    expect(detailToTask(detail({ invoiceNumber: 'INV-12' })).invoiceNumber).toBe('INV-12');
  });

  it('an ordinary step in the history reads as it always did', () => {
    const [plain, noted, created] = detailToTask(
      detail({
        timeline: [
          event({}),
          event({ fromStatus: 'EN_ROUTE_TO_PICKUP', toStatus: 'AT_PICKUP', note: 'Arrived 20 m from pickup' }),
          event({ fromStatus: null, fromStatusLabel: null, toStatus: 'UNASSIGNED', toStatusLabel: 'Unassigned', driver: null }),
        ],
      }),
    ).history;
    expect(plain).toMatchObject({ icon: 'check', text: 'At Pickup → Picked Up', who: 'Bilal' });
    expect(noted).toMatchObject({ icon: 'pin', text: 'Arrived 20 m from pickup', who: 'Bilal' });
    expect(created).toMatchObject({ text: 'Created → Unassigned', who: 'sara@example.com' });
  });

  it('a move made by hand names the status, the reason and the operator', () => {
    const [cancelled, delivered, swapped] = detailToTask(
      detail({
        timeline: [
          event({ isOverride: true, fromStatusLabel: 'Picked Up', toStatus: 'CANCELLED', toStatusLabel: 'Cancelled', note: 'Customer called' }),
          // The same step a driver's proof makes, so only the flag tells them apart.
          event({ isOverride: true, fromStatus: 'AT_DELIVERY', fromStatusLabel: 'At Delivery', toStatus: 'DELIVERED', toStatusLabel: 'Delivered', note: 'Phone died' }),
          event({ isOverride: true, fromStatus: 'PICKED_UP', toStatus: 'PICKED_UP', driver: { id: 'd2', name: 'Ahsan' }, note: 'Van broke down' }),
        ],
      }),
    ).history;
    expect(cancelled).toMatchObject({
      icon: 'x',
      text: 'Picked Up → Cancelled: Customer called',
      who: 'sara@example.com',
    });
    expect(delivered).toMatchObject({
      text: 'At Delivery → Delivered: Phone died',
      who: 'sara@example.com',
    });
    expect(swapped).toMatchObject({
      text: 'Driver changed to Ahsan: Van broke down',
      who: 'sara@example.com',
    });
  });
});
