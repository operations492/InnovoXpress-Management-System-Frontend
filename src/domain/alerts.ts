/*
 * Operator alerts — types and wording. Framework-free (no React): the server
 * sends the rule and the live order/driver, and every sentence an operator
 * reads is written here, so it can be unit-tested and changed in one place.
 */
import { businessClock, formatInZone } from './businessTime';
import type { HistoryEvent } from './types';

export type AlertRule =
  | 'NEEDS_DRIVER'
  | 'NOT_STARTED'
  | 'LATE_PICKUP'
  | 'LATE_DELIVERY'
  | 'DRIVER_SILENT'
  | 'DRIVER_SIGNED_OUT'
  | 'LONG_WAIT';
export type AlertSeverity = 'WARNING' | 'CRITICAL';
export type AlertStatus = 'OPEN' | 'CLAIMED' | 'SNOOZED' | 'RESOLVED';

export interface AlertOrderDto {
  id: string;
  orderNo: string;
  status: string;
  clientName: string;
  pickupAfter: string;
  pickupBefore: string;
  deliverBefore: string;
}

export interface AlertPersonDto {
  id: string;
  name: string;
}

export interface AlertDto {
  id: string;
  rule: AlertRule | string;
  severity: AlertSeverity;
  status: AlertStatus;
  openedAt: string;
  notifiedAt: string;
  snoozedUntil: string | null;
  claimedBy: AlertPersonDto | null;
  claimedAt: string | null;
  resolvedAt: string | null;
  resolution: 'AUTO' | 'SUPERSEDED' | 'DISMISSED' | null;
  resolutionNote: string | null;
  resolvedBy: AlertPersonDto | null;
  lateMinutes: number | null;
  order: AlertOrderDto | null;
  /** An alert about a driver: every order it is about now, most urgent first. Empty for the others. */
  orders: AlertOrderDto[];
  driver: { id: string; name: string; userId: string | null; mobile?: string | null } | null;
  facts: {
    silenceSince: string | null;
    lastPositionAt: string | null;
    signedOutAt?: string | null;
    /** Long wait: the first Arrived at that stop. */
    waitingSince?: string | null;
    stop?: 'PICKUP' | 'DELIVERY' | null;
  };
}

export interface AlertsMeta {
  serverNow: string;
  lastRunAt: string | null;
  checkerStale: boolean;
  intervalSeconds: number;
}

export interface AlertsPayload {
  open: AlertDto[];
  resolvedToday: AlertDto[];
  meta: AlertsMeta | null;
}

/* Updates: something went right. Read from the proofs, never saved as an alert. */

export interface UpdateOrderDto {
  id: string;
  orderNo: string;
  clientName: string;
  proofId: string;
}

/** Pickups or deliveries that belong together: one signature, or one driver within a few minutes. */
export interface UpdateDto {
  /** Can change when a late proof joins the group: see `updateKeys`. */
  id: string;
  kind: 'PICKUP_COMPLETED' | 'DELIVERY_COMPLETED';
  /** The newest proof in the group. */
  at: string;
  driver: AlertPersonDto | null;
  orders: UpdateOrderDto[];
}

/** An order chat with messages from the driver that no operator has read. */
export interface OrderMessageDto {
  consignmentId: string;
  orderNo: string;
  clientReference: string | null;
  driverName: string;
  unread: number;
  lastMessageAt: string;
}

export interface UpdatesPayload {
  completed: UpdateDto[];
  messages: OrderMessageDto[];
}

export interface AlertEventDto {
  id: string;
  kind: 'OPENED' | 'ESCALATED' | 'CLAIMED' | 'SNOOZED' | 'REOPENED' | 'DISMISSED' | 'RESOLVED';
  at: string;
  actorName: string | null;
  note: string | null;
  rule: string;
  severity: string;
  lateMinutes: number | null;
  resolution: string | null;
}

/** Whatever the server (or a test stub) sent, as a safe payload. Anything unexpected reads as empty. */
export function normalizeAlerts(raw: unknown): AlertsPayload {
  const body = raw as { data?: { open?: unknown; resolvedToday?: unknown }; meta?: AlertsMeta } | null;
  const open = Array.isArray(body?.data?.open) ? (body!.data!.open as AlertDto[]) : [];
  const resolvedToday = Array.isArray(body?.data?.resolvedToday) ? (body!.data!.resolvedToday as AlertDto[]) : [];
  const meta = body?.meta && typeof body.meta.serverNow === 'string' ? body.meta : null;
  return { open, resolvedToday, meta };
}

/** The same rule for today's updates; a group of a kind this console does not know is left out. */
export function normalizeUpdates(raw: unknown): UpdatesPayload {
  const data = (raw as { data?: { completed?: unknown; messages?: unknown } } | null)?.data;
  const completed = Array.isArray(data?.completed) ? (data.completed as (UpdateDto | null)[]) : [];
  const messages = Array.isArray(data?.messages) ? (data.messages as (OrderMessageDto | null)[]) : [];
  return {
    completed: completed.filter((u): u is UpdateDto => !!u && u.kind in UPDATE_TITLE && !!u.orders?.length),
    messages: messages.filter((m) => m !== null),
  };
}

export const RULE_TITLE: Record<AlertRule, string> = {
  NEEDS_DRIVER: 'Needs a driver',
  NOT_STARTED: "Driver hasn't started",
  LATE_PICKUP: 'Late for pickup',
  LATE_DELIVERY: 'Late delivery',
  DRIVER_SILENT: 'Driver location not received',
  DRIVER_SIGNED_OUT: 'Driver signed out',
  LONG_WAIT: 'Long wait at stop',
};

export function alertTitle(rule: string): string {
  return RULE_TITLE[rule as AlertRule] ?? 'Alert';
}

/** The buttons on each alert, in order — exactly the set agreed. */
export type AlertAction = 'assign' | 'reassign' | 'call' | 'chat' | 'claim' | 'liveLocation' | 'snooze';

export const ALERT_ACTIONS: Record<AlertRule, AlertAction[]> = {
  NEEDS_DRIVER: ['assign', 'claim', 'snooze'],
  NOT_STARTED: ['reassign', 'chat', 'claim', 'liveLocation', 'snooze'],
  LATE_PICKUP: ['chat', 'claim', 'snooze', 'liveLocation'],
  LATE_DELIVERY: ['chat', 'claim', 'snooze', 'liveLocation'],
  DRIVER_SILENT: ['chat', 'liveLocation', 'claim'],
  DRIVER_SIGNED_OUT: ['reassign', 'call', 'claim'],
  LONG_WAIT: ['chat', 'claim', 'snooze', 'liveLocation'],
};

export function alertActions(rule: string): AlertAction[] {
  return ALERT_ACTIONS[rule as AlertRule] ?? ['claim'];
}

/**
 * The orders an alert is about now. An alert about a driver also names one
 * `order`, but only the first one it opened with, which may have moved on since.
 */
export function alertOrders(a: AlertDto): AlertOrderDto[] {
  return a.orders.length ? a.orders : a.order ? [a.order] : [];
}

const MIN = 60_000;

/** Whole minutes from `fromIso` to `nowMs`, never negative. */
export function minutesSince(fromIso: string | null | undefined, nowMs: number): number {
  if (!fromIso) return 0;
  const t = Date.parse(fromIso);
  return Number.isFinite(t) ? Math.max(0, Math.floor((nowMs - t) / MIN)) : 0;
}

export function minutesUntil(toIso: string, nowMs: number): number {
  const t = Date.parse(toIso);
  return Number.isFinite(t) ? Math.max(0, Math.ceil((t - nowMs) / MIN)) : 0;
}

/** "45 min" or "1 h 5 min". */
export function durationText(min: number): string {
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

const clock = (iso: string | null | undefined) => (iso ? businessClock(iso) : '—');

/** "10:30 – 11:00 AM" style window text (both ends in business time). */
export function windowText(fromIso: string, toIso: string): string {
  return `${clock(fromIso)} – ${clock(toIso)}`;
}

/** One plain sentence saying what is wrong, for the pop-up and the centre row. */
export function alertSentence(a: AlertDto, nowMs: number): string {
  const driver = a.driver?.name ?? 'The driver';
  const o = a.order;
  switch (a.rule) {
    case 'NEEDS_DRIVER': {
      if (!o) return 'This order has no driver.';
      const opensIn = minutesUntil(o.pickupAfter, nowMs);
      if (Date.parse(o.pickupBefore) < nowMs) {
        return `No driver yet, and the pickup window closed at ${clock(o.pickupBefore)}.`;
      }
      if (opensIn === 0) return `No driver yet, and the pickup window opened at ${clock(o.pickupAfter)}.`;
      return `No driver yet. Pickup opens at ${clock(o.pickupAfter)} (in ${durationText(opensIn)}).`;
    }
    case 'NOT_STARTED':
      return o
        ? `${driver} hasn't tapped Start Pickup Task. The pickup window opened at ${clock(o.pickupAfter)}.`
        : `${driver} hasn't started this job.`;
    case 'LATE_PICKUP':
      return o
        ? `The pickup window closed at ${clock(o.pickupBefore)} and the goods haven't been collected.`
        : 'The pickup is late.';
    case 'LATE_DELIVERY':
      return o ? `Was due by ${clock(o.deliverBefore)} and isn't delivered yet.` : 'The delivery is late.';
    case 'DRIVER_SILENT': {
      const silent = durationText(minutesSince(a.facts.silenceSince, nowMs));
      const more = a.orders.length > 1 ? ` (${a.orders.length} orders in progress)` : '';
      return `${driver} has sent no location for ${silent} while carrying a job${more}.`;
    }
    case 'DRIVER_SIGNED_OUT': {
      // The app also ends the shift when location is switched off, so it says both.
      const at = a.facts.signedOutAt ? `, at ${clock(a.facts.signedOutAt)}` : '';
      const jobs = `${a.orders.length || 1} ${a.orders.length > 1 ? 'jobs' : 'job'}`;
      return `${driver} signed out, or location was turned off on the phone${at}, with ${jobs} still to do.`;
    }
    case 'LONG_WAIT': {
      const where = a.facts.stop === 'DELIVERY' ? 'at the delivery stop' : 'at the pickup';
      const waited = durationText(minutesSince(a.facts.waitingSince, nowMs));
      const more = a.orders.length > 1 ? ` (${a.orders.length} orders)` : '';
      return `${driver} arrived ${where} ${waited} ago and there is no proof yet${more}.`;
    }
    default:
      return 'Something on this order needs attention.';
  }
}

/** How a resolved alert ended, for the "Resolved today" tab. */
export function resolutionText(a: AlertDto): string {
  if (a.resolution === 'DISMISSED') {
    const who = a.resolvedBy?.name ?? 'Someone';
    return `Dismissed by ${who}${a.resolutionNote ? `: “${a.resolutionNote}”` : ''}`;
  }
  if (a.resolution === 'SUPERSEDED') return 'Replaced by Late for pickup';
  if (a.lateMinutes !== null && a.lateMinutes !== undefined) {
    const what = a.rule === 'LATE_PICKUP' ? 'Picked up' : 'Delivered';
    return a.lateMinutes === 0 ? `${what} just in time` : `${what} ${durationText(a.lateMinutes)} late`;
  }
  return 'Resolved by itself';
}

/** Alert events as Task History rows (merged with tracking events and the price log). */
export function alertHistoryEvents(events: AlertEventDto[]): HistoryEvent[] {
  return events.map((e) => {
    const title = alertTitle(e.rule);
    let text: string;
    switch (e.kind) {
      case 'OPENED':
        text = `Alert: ${title}`;
        break;
      case 'ESCALATED':
        text = `Alert became critical: ${title}`;
        break;
      case 'CLAIMED':
        text = `Alert taken on: ${title}`;
        break;
      case 'SNOOZED':
        text = `Alert snoozed${e.note ? ` ${e.note}` : ''}: ${title}`;
        break;
      case 'REOPENED':
        // A snooze ended, or another load has waited too long at the same stop.
        text = `Alert is back: ${title}`;
        break;
      case 'DISMISSED':
        text = `Alert dismissed: ${title}${e.note ? ` — “${e.note}”` : ''}`;
        break;
      case 'RESOLVED':
        text =
          e.lateMinutes !== null && e.lateMinutes !== undefined
            ? `Alert closed: ${title} (${e.rule === 'LATE_PICKUP' ? 'picked up' : 'delivered'} ${durationText(e.lateMinutes)} late)`
            : `Alert closed: ${title}`;
        break;
      default:
        text = `Alert: ${title}`;
    }
    return {
      icon: 'note',
      text,
      time: formatInZone(e.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
      who: e.actorName ?? 'System',
      at: e.at,
    };
  });
}

/** Key under which a pop-up is shown once: a new key (escalation, snooze ended) pops again. */
export const popKey = (a: Pick<AlertDto, 'id' | 'notifiedAt'>) => `${a.id}:${a.notifiedAt}`;

/** Is this alert asking the whole team for attention right now? */
export const wantsAttention = (a: AlertDto) => a.status === 'OPEN' && !a.claimedBy;

export const UPDATE_TITLE: Record<UpdateDto['kind'], string> = {
  PICKUP_COMPLETED: 'Pickup completed',
  DELIVERY_COMPLETED: 'Delivery completed',
};

/** "25 orders picked up by Ali". */
export function updateSentence(u: UpdateDto): string {
  const n = u.orders.length;
  const what = u.kind === 'PICKUP_COMPLETED' ? 'picked up' : 'delivered';
  return `${n} ${n === 1 ? 'order' : 'orders'} ${what}${u.driver ? ` by ${u.driver.name}` : ''}`;
}

export function messageTitle(m: OrderMessageDto): string {
  return m.unread > 1 ? `${m.unread} new messages from ${m.driverName}` : `New message from ${m.driverName}`;
}

/**
 * What a group is remembered by: its proofs. A late proof or a correction can
 * move or join groups, so the group's id and time can change for old news.
 */
export const updateKeys = (u: UpdateDto) => u.orders.map((o) => `proof:${o.proofId}`);
export const messageKey = (m: OrderMessageDto) => `msg:${m.consignmentId}:${m.lastMessageAt}`;
