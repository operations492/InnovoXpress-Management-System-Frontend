import { describe, it, expect, beforeAll } from 'vitest';
import { setBusinessTimeZone } from '../businessTime';
import {
  alertActions,
  alertHistoryEvents,
  alertOrders,
  alertSentence,
  alertTitle,
  durationText,
  messageKey,
  messageTitle,
  normalizeAlerts,
  normalizeUpdates,
  popKey,
  resolutionText,
  updateKeys,
  updateSentence,
  wantsAttention,
  type AlertDto,
  type OrderMessageDto,
  type UpdateDto,
} from '../alerts';

beforeAll(() => setBusinessTimeZone('America/Toronto'));

// 15:00 UTC = 10:00 AM in Toronto (EST).
const NOW = Date.parse('2026-12-12T15:00:00.000Z');
const iso = (min: number) => new Date(NOW + min * 60_000).toISOString();

function alert(p: Partial<AlertDto> = {}): AlertDto {
  return {
    id: 'a1',
    rule: 'NEEDS_DRIVER',
    severity: 'WARNING',
    status: 'OPEN',
    openedAt: iso(-1),
    notifiedAt: iso(-1),
    snoozedUntil: null,
    claimedBy: null,
    claimedAt: null,
    resolvedAt: null,
    resolution: null,
    resolutionNote: null,
    resolvedBy: null,
    lateMinutes: null,
    order: {
      id: 'c1',
      orderNo: 'DRZ-20261212-0012',
      status: 'UNASSIGNED',
      clientName: 'Daraz',
      pickupAfter: iso(58),
      pickupBefore: iso(88),
      deliverBefore: iso(240),
    },
    orders: [],
    driver: { id: 'd1', name: 'Usman Ali', userId: 'u1' },
    facts: { silenceSince: null, lastPositionAt: null },
    ...p,
  };
}

/** `n` live orders of a per-driver alert: o1, o2, … */
const orders = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `o${i + 1}`,
    orderNo: `DRZ-${i + 1}`,
    status: 'AT_PICKUP',
    clientName: 'Daraz',
    pickupAfter: iso(-60),
    pickupBefore: iso(60),
    deliverBefore: iso(240),
  }));

describe('alert wording', () => {
  it('says when the pickup opens for an order with no driver', () => {
    expect(alertSentence(alert(), NOW)).toMatch(/^No driver yet\. Pickup opens at 10:58\sAM \(in 58 min\)\.$/u);
  });

  it('counts a silent driver in whole minutes', () => {
    const a = alert({ rule: 'DRIVER_SILENT', facts: { silenceSince: iso(-12), lastPositionAt: iso(-12) } });
    expect(alertSentence(a, NOW)).toBe('Usman Ali has sent no location for 12 min while carrying a job.');
  });

  it('says a driver signed out, or lost location, and how many jobs are left', () => {
    const facts = { silenceSince: null, lastPositionAt: null, signedOutAt: iso(-5) };
    const a = alert({ rule: 'DRIVER_SIGNED_OUT', orders: orders(3), facts });
    expect(alertTitle(a.rule)).toBe('Driver signed out');
    expect(alertSentence(a, NOW)).toMatch(
      /^Usman Ali signed out, or location was turned off on the phone, at 9:55\sAM, with 3 jobs still to do\.$/u,
    );
    // A driver who was never on shift has no sign-out time.
    expect(
      alertSentence({ ...a, orders: orders(1), facts: { ...facts, signedOutAt: null } }, NOW),
    ).toBe('Usman Ali signed out, or location was turned off on the phone, with 1 job still to do.');
  });

  it('counts a long wait from the first arrival, at either stop', () => {
    const facts = { silenceSince: null, lastPositionAt: null, waitingSince: iso(-35), stop: 'PICKUP' as const };
    const a = alert({ rule: 'LONG_WAIT', orders: orders(25), facts });
    expect(alertTitle(a.rule)).toBe('Long wait at stop');
    expect(alertSentence(a, NOW)).toBe(
      'Usman Ali arrived at the pickup 35 min ago and there is no proof yet (25 orders).',
    );
    expect(
      alertSentence({ ...a, orders: orders(1), facts: { ...facts, waitingSince: iso(-65), stop: 'DELIVERY' } }, NOW),
    ).toBe('Usman Ali arrived at the delivery stop 1 h 5 min ago and there is no proof yet.');
  });

  it('writes long durations in hours', () => {
    expect(durationText(65)).toBe('1 h 5 min');
    expect(durationText(120)).toBe('2 h');
  });

  it('describes how an alert ended', () => {
    expect(resolutionText(alert({ rule: 'LATE_PICKUP', lateMinutes: 9 }))).toBe('Picked up 9 min late');
    expect(
      resolutionText(
        alert({ resolution: 'DISMISSED', resolvedBy: { id: 'u2', name: 'Sara' }, resolutionNote: 'customer moved it' }),
      ),
    ).toBe('Dismissed by Sara: “customer moved it”');
  });
});

describe('alert buttons', () => {
  it('match the Phase 1 sets exactly', () => {
    expect(alertActions('NEEDS_DRIVER')).toEqual(['assign', 'claim', 'snooze']);
    expect(alertActions('NOT_STARTED')).toEqual(['reassign', 'chat', 'claim', 'liveLocation', 'snooze']);
    expect(alertActions('LATE_PICKUP')).toEqual(['chat', 'claim', 'snooze', 'liveLocation']);
    expect(alertActions('LATE_DELIVERY')).toEqual(['chat', 'claim', 'snooze', 'liveLocation']);
    expect(alertActions('DRIVER_SILENT')).toEqual(['chat', 'liveLocation', 'claim']);
  });

  it('match the two rules added later', () => {
    expect(alertActions('DRIVER_SIGNED_OUT')).toEqual(['reassign', 'call', 'claim']);
    expect(alertActions('LONG_WAIT')).toEqual(['chat', 'claim', 'snooze', 'liveLocation']);
  });
});

describe('alert state helpers', () => {
  it('reads anything unexpected as an empty payload', () => {
    expect(normalizeAlerts({ data: [], meta: {} })).toEqual({ open: [], resolvedToday: [], meta: null });
    expect(normalizeAlerts(undefined)).toEqual({ open: [], resolvedToday: [], meta: null });
  });

  it('pops again when the alert is re-announced', () => {
    expect(popKey(alert())).not.toBe(popKey(alert({ notifiedAt: iso(0) })));
  });

  it('only open, unclaimed alerts ask for attention', () => {
    expect(wantsAttention(alert())).toBe(true);
    expect(wantsAttention(alert({ status: 'CLAIMED', claimedBy: { id: 'u2', name: 'Sara' } }))).toBe(false);
    expect(wantsAttention(alert({ status: 'SNOOZED' }))).toBe(false);
  });

  it('goes by the live list of orders, and by the one order only when there is no list', () => {
    const perDriver = alert({ rule: 'DRIVER_SILENT', orders: orders(2) });
    expect(alertOrders(perDriver).map((o) => o.id)).toEqual(['o1', 'o2']);
    expect(alertOrders(alert()).map((o) => o.id)).toEqual(['c1']);
    expect(alertOrders(alert({ order: null }))).toEqual([]);
  });

  it('says only that an alert is back: a snooze ended, or another load waited too long', () => {
    const [row] = alertHistoryEvents([
      {
        id: 'e2',
        kind: 'REOPENED',
        at: iso(0),
        actorName: null,
        note: null,
        rule: 'LONG_WAIT',
        severity: 'WARNING',
        lateMinutes: null,
        resolution: null,
      },
    ]);
    expect(row.text).toBe('Alert is back: Long wait at stop');
  });

  it('turns alert events into Task History rows', () => {
    const [row] = alertHistoryEvents([
      {
        id: 'e1',
        kind: 'DISMISSED',
        at: iso(0),
        actorName: 'Sara',
        note: 'customer confirmed',
        rule: 'LATE_PICKUP',
        severity: 'CRITICAL',
        lateMinutes: null,
        resolution: null,
      },
    ]);
    expect(row.text).toBe('Alert dismissed: Late for pickup — “customer confirmed”');
    expect(row.who).toBe('Sara');
    expect(row.at).toBe(iso(0));
  });
});

describe('updates', () => {
  const update = (p: Partial<UpdateDto> = {}): UpdateDto => ({
    id: 'p1',
    kind: 'PICKUP_COMPLETED',
    at: iso(-1),
    driver: { id: 'd1', name: 'Ali' },
    orders: orders(25).map((o) => ({ id: o.id, orderNo: o.orderNo, clientName: o.clientName, proofId: `p-${o.id}` })),
    ...p,
  });
  const message = (p: Partial<OrderMessageDto> = {}): OrderMessageDto => ({
    consignmentId: 'c1',
    orderNo: 'DRZ-1',
    clientReference: null,
    driverName: 'Ali',
    unread: 1,
    lastMessageAt: iso(-1),
    ...p,
  });

  it('counts the orders and names the driver', () => {
    expect(updateSentence(update())).toBe('25 orders picked up by Ali');
    expect(updateSentence(update({ kind: 'DELIVERY_COMPLETED', orders: update().orders.slice(0, 1), driver: null }))).toBe(
      '1 order delivered',
    );
  });

  it('remembers a group by its proofs, never by its id', () => {
    const a = update({ orders: update().orders.slice(0, 2) });
    expect(updateKeys(a)).toEqual(['proof:p-o1', 'proof:p-o2']);
    expect(updateKeys({ ...a, id: 'another' })).toEqual(updateKeys(a));
  });

  it('remembers a message by its order and time, and counts several', () => {
    expect(messageKey(message())).not.toBe(messageKey(message({ lastMessageAt: iso(0) })));
    expect(messageTitle(message())).toBe('New message from Ali');
    expect(messageTitle(message({ unread: 3 }))).toBe('3 new messages from Ali');
  });

  it('reads anything unexpected as nothing', () => {
    const none = { completed: [], messages: [] };
    expect(normalizeUpdates(undefined)).toEqual(none);
    expect(normalizeUpdates({ data: null })).toEqual(none);
    // The body of GET /api/alerts, as a test stub or an old proxy may send it.
    expect(normalizeUpdates({ data: { open: [], resolvedToday: [] }, meta: {} })).toEqual(none);
    expect(normalizeUpdates({ data: { completed: 'x', messages: {} } })).toEqual(none);
  });

  it('keeps what it knows and leaves out what it cannot show', () => {
    const good = update();
    const body = {
      data: {
        completed: [good, null, { ...good, kind: 'RETURN_COMPLETED' }, { ...good, orders: undefined }, { ...good, orders: [] }],
        messages: [message(), null],
      },
    };
    expect(normalizeUpdates(body)).toEqual({ completed: [good], messages: [message()] });
  });
});
