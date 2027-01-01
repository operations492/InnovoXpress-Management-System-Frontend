import { createContext, useContext } from 'react';
import type { AlertDto, AlertsMeta, AlertSeverity, OrderMessageDto, UpdateDto } from '@/domain/alerts';
import type { ViewTaskTab } from '@/features/tasks/components/ViewTaskModal';
import type { ShiftDto, ShiftUpdateDto } from '@/lib/api';

/* The alerts context lives apart from AlertsProvider so the pop-up and centre
   components can read it without importing the provider (no import cycle). */

/**
 * Today's completed jobs and the unread order chats. Not under ['alerts']: every
 * alert that opens or closes would otherwise read the day's proofs again.
 */
export const ALERT_UPDATES_KEY = ['alert-updates'] as const;

export interface Pop {
  key: string;
  id: string;
  severity: AlertSeverity;
}

/** Something went right, or a driver wrote: nothing to claim or snooze. */
export type InfoPop =
  /** `held`: someone opened its list of orders, so it does not fade. */
  | { key: string; type: 'update'; update: UpdateDto; held: boolean }
  | { key: string; type: 'message'; message: OrderMessageDto }
  /** What a driver did with a customer shift. */
  | { key: string; type: 'shift'; update: ShiftUpdateDto };

export type CentreTab = 'open' | 'mine' | 'resolved' | 'updates';

/** How the hosted order view opens: on a given tab, else its usual first one. */
export interface OpenOrderOptions {
  tab?: ViewTaskTab;
}

export interface AlertsValue {
  open: AlertDto[];
  resolvedToday: AlertDto[];
  meta: AlertsMeta | null;
  loaded: boolean;
  failed: boolean;
  /** Server-corrected now, ticking every 30 s, for "12 min ago" style counters. */
  nowMs: number;
  meId: string;
  busyId: string | null;
  /** Pop-ups currently shown, Critical first, newest first within each, and how many more are waiting. */
  pops: { alert: AlertDto; pop: Pop }[];
  morePops: number;
  /** Info pop-ups, only in the places the alerts leave free. */
  infoPops: InfoPop[];
  /** Both work for either kind of pop-up. */
  hidePop: (key: string) => void;
  /** Someone opened its list of orders: it no longer fades, and keeps its place. */
  holdPop: (key: string) => void;
  /** Today's completed pickups and deliveries, newest first. */
  updates: UpdateDto[];
  updatesFailed: boolean;
  centreOpen: boolean;
  setCentreOpen: (open: boolean) => void;
  centreTab: CentreTab;
  setCentreTab: (tab: CentreTab) => void;
  claim: (a: AlertDto) => Promise<boolean>;
  snooze: (a: AlertDto, minutes: 15 | 30 | 60) => Promise<boolean>;
  dismiss: (a: AlertDto, reason: string) => Promise<boolean>;
  openOrder: (consignmentId: string, opts?: OpenOrderOptions) => void;
  openLiveLocation: (consignmentId: string) => void;
  openAssign: (consignmentId: string) => void;
  /** For an order already under way: Change status, to give it another driver at the step it is on. */
  openChangeDriver: (consignmentId: string) => Promise<void>;
  /** The customer shift of each driver who has one open. Read here once, not by every row that marks it. */
  openShiftOf: ReadonlyMap<string, ShiftDto>;
  /** With the driver of an alert or of a customer shift. */
  openChat: (a: Pick<AlertDto, 'driver'>) => Promise<void>;
}

export const AlertsContext = createContext<AlertsValue | null>(null);

/** Null outside the provider or for non-ops users — callers render nothing then. */
export function useAlerts(): AlertsValue | null {
  return useContext(AlertsContext);
}
