import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { useAuth } from '@/state/AuthProvider';
import { useToast } from '@/components/Toast';
import { ApiError, api, type ShiftDto } from '@/lib/api';
import { subscribeToAlerts } from '@/lib/alertsRealtime';
import { orderChatKey } from '@/lib/chatCache';
import {
  messageKey,
  normalizeAlerts,
  normalizeUpdates,
  popKey,
  updateKeys,
  wantsAttention,
  type AlertDto,
} from '@/domain/alerts';
import {
  ALERT_UPDATES_KEY,
  AlertsContext,
  type AlertsValue,
  type CentreTab,
  type InfoPop,
  type OpenOrderOptions,
  type Pop,
} from '@/store/alertsContext';
import { canAssignDriver, statusLabel } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import { useTasksStore } from '@/store/TasksProvider';
import { useChatStore } from '@/store/ChatProvider';
import { useChatActions } from '@/features/chat/hooks/useChatActions';
import { useTask } from '@/features/tasks/hooks/useTasks';
import { useTaskActions } from '@/features/tasks/hooks/useTaskActions';
import { ViewTaskModal, type ViewTaskTab } from '@/features/tasks/components/ViewTaskModal';
import { DriverLocationModal } from '@/features/tasks/components/DriverLocationModal';
import { DriverAssignPopover } from '@/features/tasks/components/DriverAssignPopover';
import { ChangeStatusModal } from '@/features/tasks/components/ChangeStatusModal';
import { AlertToasts } from '@/components/alerts/AlertToasts';
import { playAlertTone } from '@/components/alerts/alertTone';
import { SHIFT_NEWS, useShiftNeeds, type ShiftNeed } from '@/components/alerts/shiftPops';
import { ShiftWindows } from '@/features/shifts/components/ShiftWindows';
import { SHIFTS_KEY, useOpenShiftOf, useShiftsLive } from '@/features/shifts/live';
import { useWindowOpen } from '@/components/ui/open-windows';

/**
 * Operator alerts.
 *
 * Mounted innermost in AppProviders so it can use the task, driver and chat
 * stores, and so its Realtime subscription survives route changes. Operators
 * and admins only: for anyone else it renders its children and nothing else.
 *
 * It owns five things:
 *  - the alerts query (GET /api/alerts), refreshed by `ops:alerts` events and a
 *    slow poll underneath, because Realtime delivery is best-effort;
 *  - today's updates (GET /api/alerts/updates): completed pickups and deliveries,
 *    and unread order chats. DispatchRealtimeProvider refreshes them when an order
 *    changes;
 *  - which alerts and updates have popped up (once each and per re-announcement,
 *    never as a burst on sign-in or reload);
 *  - the customer shifts that wait for somebody and what drivers did with theirs, in
 *    the same stack and refreshed over the same channel;
 *  - the existing windows an alert opens — the order view, the driver's live
 *    location, the assign picker and Change status — so they work from any page.
 */

export const ALERTS_KEY = ['alerts'] as const;

/** How many pop-ups may be on screen at once; the rest wait in the Alert Centre. */
export const MAX_POPS = 3;
const WARNING_POP_MS = 8_000;
const INFO_POP_MS = 6_000;
const POLL_MS = 60_000;

const isCritical = (a: AlertDto) => a.severity === 'CRITICAL';

/** The pop-ups that get one of the `room` places, lowest rank first. The order they are drawn in does not change. */
function placed<T>(pops: T[], room: number, rank: (pop: T) => number): T[] {
  const chosen = new Set([...pops].sort((a, b) => rank(a) - rank(b)).slice(0, room));
  return pops.filter((p) => chosen.has(p));
}

export function AlertsProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const isOps = user.role === 'operator' || user.role === 'admin';
  if (!isOps) return <>{children}</>;
  return <AlertsHost meId={user.id}>{children}</AlertsHost>;
}

function AlertsHost({ meId, children }: { meId: string; children: ReactNode }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const { flash } = useToast();
  const tasksStore = useTasksStore();
  const taskActions = useTaskActions();
  const { openDirect } = useChatActions();
  const { setActiveConversationId } = useChatStore();

  // --- data -----------------------------------------------------------------
  const query = useQuery({
    queryKey: ALERTS_KEY,
    queryFn: () => api.getAlerts(),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: POLL_MS,
    staleTime: 10_000,
  });
  const payload = useMemo(() => normalizeAlerts(query.data), [query.data]);

  const { shifts, updates: shiftUpdates } = useShiftsLive().data ?? {};
  const openShiftOf = useOpenShiftOf();

  useEffect(() => {
    // Coalesce a burst of events (a sweep that opens five alerts) into one refetch.
    const soon = new Map<readonly string[], ReturnType<typeof setTimeout>>();
    const readAgain = (queryKey: readonly string[]) => {
      if (soon.has(queryKey)) return;
      soon.set(
        queryKey,
        setTimeout(() => {
          soon.delete(queryKey);
          void qc.invalidateQueries({ queryKey });
        }, 300),
      );
    };
    const unsubscribe = subscribeToAlerts({
      onChange: () => readAgain(ALERTS_KEY),
      onShiftChange: () => readAgain(SHIFTS_KEY),
      onSubscribed: () => {
        readAgain(ALERTS_KEY);
        readAgain(SHIFTS_KEY);
      },
    });
    return () => {
      soon.forEach((timer) => clearTimeout(timer));
      unsubscribe();
    };
  }, [qc]);

  // --- clock ----------------------------------------------------------------
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setTick(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  const offset = useMemo(
    () => (payload.meta ? Date.parse(payload.meta.serverNow) - Date.now() : 0),
    [payload.meta],
  );
  const nowMs = tick + offset;

  // --- pop-ups --------------------------------------------------------------
  const seen = useRef<Set<string> | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [pops, setPops] = useState<Pop[]>([]);

  /** Info pop-ups by key, newest first. */
  const [infoKeys, setInfoKeys] = useState<string[]>([]);
  /** Pop-ups whose list of orders someone opened. */
  const [held, setHeld] = useState<ReadonlySet<string>>(() => new Set());

  const stopTimer = useCallback((key: string) => {
    const t = timers.current.get(key);
    if (t) clearTimeout(t);
    timers.current.delete(key);
  }, []);
  const hidePop = useCallback(
    (key: string) => {
      stopTimer(key);
      setPops((prev) => prev.filter((p) => p.key !== key));
      setInfoKeys((prev) => prev.filter((k) => k !== key));
    },
    [stopTimer],
  );
  const holdPop = useCallback(
    (key: string) => {
      stopTimer(key);
      setHeld((prev) => new Set(prev).add(key));
    },
    [stopTimer],
  );

  useEffect(() => {
    if (!query.isSuccess) return;
    const active = payload.open.filter(wantsAttention);
    if (seen.current === null) {
      // First load after sign-in or reload: everything already open goes to the
      // Alert Centre quietly. Only what happens from now on pops up.
      seen.current = new Set(active.map(popKey));
      return;
    }
    const fresh = active.filter((a) => !seen.current!.has(popKey(a)));
    const activeKeys = new Set(active.map(popKey));
    for (const a of fresh) seen.current.add(popKey(a));
    setPops((prev) => {
      const kept = prev.filter((p) => activeKeys.has(p.key));
      const added = fresh.map((a) => ({ key: popKey(a), id: a.id, severity: a.severity }));
      return added.length || kept.length !== prev.length ? [...added, ...kept] : prev;
    });
    if (fresh.some((a) => a.severity === 'CRITICAL')) playAlertTone();
  }, [query.isSuccess, payload]);

  // A Warning leaves after 8 seconds on screen. While a window is open its card is hidden
  // (AlertToasts), so then the clock stands still, and it starts when the window closes.
  const windowOpen = useWindowOpen();
  useEffect(() => {
    for (const { key, severity } of pops) {
      if (severity !== 'WARNING' || held.has(key)) continue; // Critical stays until someone acts
      if (windowOpen) stopTimer(key);
      else if (!timers.current.has(key)) {
        timers.current.set(
          key,
          setTimeout(() => hidePop(key), WARNING_POP_MS),
        );
      }
    }
  }, [pops, held, windowOpen, stopTimer, hidePop]);

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const t of map.values()) clearTimeout(t);
      map.clear();
    };
  }, []);

  const waitingPops = useMemo(() => {
    const byKey = new Map(payload.open.filter(wantsAttention).map((a) => [popKey(a), a]));
    return (
      pops
        .filter((p) => byKey.has(p.key))
        .map((p) => ({ pop: p, alert: byKey.get(p.key)! }))
        // Critical first; the sort is stable, so newest first within each.
        .sort((a, b) => Number(isCritical(b.alert)) - Number(isCritical(a.alert)))
    );
  }, [pops, payload.open]);
  const { needs, hide: hideShift } = useShiftNeeds(shifts);
  // The Shifts page shows them itself, with its buttons just where the cards would lie.
  const onShiftsPage = location.pathname === '/shifts';
  const shiftNeeds = useMemo(() => (onShiftsPage ? [] : needs), [onShiftsPage, needs]);
  /** The places go to requests for a shift, then to the alerts. */
  const [shownRequests, shownPops] = useMemo(() => {
    // A newer alert takes the place of one nobody is reading: a list someone opened stays.
    const rank = (p: ShiftNeed | (typeof waitingPops)[number]) =>
      'shift' in p ? -1 : (isCritical(p.alert) ? 0 : 2) + (held.has(p.pop.key) ? 0 : 1);
    const shown = placed([...shiftNeeds.filter((n) => !n.issue), ...waitingPops], MAX_POPS, rank);
    return [shown.filter((p) => 'shift' in p), shown.filter((p) => 'pop' in p)];
  }, [shiftNeeds, waitingPops, held]);

  // --- updates ----------------------------------------------------------------
  const updatesQuery = useQuery({
    queryKey: ALERT_UPDATES_KEY,
    queryFn: () => api.getAlertUpdates(),
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: POLL_MS,
    staleTime: 10_000,
  });
  const news = useMemo(() => normalizeUpdates(updatesQuery.data), [updatesQuery.data]);
  /** The places the alerts leave free: an info pop-up never pushes an alert off the screen. Hidden ones take none. */
  const infoRoom = MAX_POPS - (windowOpen ? 0 : shownRequests.length + shownPops.length);
  const showInfo = useCallback(
    (keys: string[]) => {
      if (keys.length === 0) return;
      setInfoKeys((prev) => [...keys, ...prev]);
      for (const key of keys) {
        timers.current.set(
          key,
          setTimeout(() => hidePop(key), INFO_POP_MS),
        );
      }
    },
    [hidePop],
  );
  const seenInfo = useRef<Set<string> | null>(null);

  useEffect(() => {
    if (!updatesQuery.isSuccess) return;
    const seen = seenInfo.current;
    seenInfo.current = new Set([
      ...(seen ?? []),
      ...news.completed.flatMap(updateKeys),
      ...news.messages.map(messageKey),
    ]);
    // What happened before sign-in or reload is in the Updates tab, not on screen.
    if (seen === null) return;

    const messages = news.messages
      .filter((m) => !seen.has(messageKey(m)) && !isChatOpen(qc, m.consignmentId))
      .map(messageKey);
    // Only a group with none of its proofs seen before is an event of its own: one that
    // grew, shrank or joined another after a late proof or a correction is old news.
    const completed = news.completed
      .map(updateKeys)
      .filter((keys) => !keys.some((k) => seen.has(k)))
      .map(([first]) => first);
    // After a laptop wakes there may be dozens: the newest get the room there is.
    showInfo([...messages, ...completed].slice(0, infoRoom));
  }, [updatesQuery.isSuccess, news, infoRoom, showInfo, qc]);

  // The same for the customer shifts: what is in the first answer is old news.
  const seenShifts = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!shiftUpdates) return;
    const seen = seenShifts.current;
    seenShifts.current = new Set(shiftUpdates.map((u) => u.id));
    if (seen === null) return;
    const fresh = shiftUpdates.filter((u) => SHIFT_NEWS[u.kind] && !seen.has(u.id));
    showInfo(fresh.slice(0, infoRoom).map((u) => u.id));
  }, [shiftUpdates, infoRoom, showInfo]);

  const infoPops = useMemo(() => {
    const live = infoKeys.flatMap((key): InfoPop[] => {
      const update = news.completed.find((u) => updateKeys(u).includes(key));
      if (update) return [{ key, type: 'update', update, held: held.has(key) }];
      // Read by a colleague, or followed by a newer one: this message is over.
      const message = news.messages.find((m) => messageKey(m) === key);
      if (message) return [{ key, type: 'message', message }];
      const shift = shiftUpdates?.find((u) => u.id === key);
      return shift ? [{ key, type: 'shift', update: shift }] : [];
    });
    return placed(live, infoRoom, (p) => (held.has(p.key) ? 0 : 1));
  }, [infoKeys, news, shiftUpdates, infoRoom, held]);

  // A problem with a shift can stand for hours, so it gets what all the others leave free
  // and is back when they have faded.
  const shownShifts = [
    ...shownRequests,
    ...shiftNeeds.filter((n) => n.issue).slice(0, infoRoom - infoPops.length),
  ];

  // --- actions --------------------------------------------------------------
  const [busyId, setBusyId] = useState<string | null>(null);
  const run = useCallback(
    async (id: string, fn: () => Promise<unknown>) => {
      setBusyId(id);
      try {
        await fn();
        return true;
      } catch (err) {
        flash(err instanceof ApiError ? err.message : 'Something went wrong. Try again.');
        return false;
      } finally {
        setBusyId(null);
        void qc.invalidateQueries({ queryKey: ALERTS_KEY });
      }
    },
    [flash, qc],
  );

  const [centreOpen, setCentreOpen] = useState(false);
  const [centreTab, setCentreTab] = useState<CentreTab>('open');
  const [viewId, setViewId] = useState<string | null>(null);
  const [viewTab, setViewTab] = useState<ViewTaskTab | undefined>(undefined);
  const closeView = useCallback(() => {
    setViewId(null);
    setViewTab(undefined);
  }, []);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [assignId, setAssignId] = useState<string | null>(null);
  const [changeId, setChangeId] = useState<string | null>(null);
  const [refusing, setRefusing] = useState<ShiftDto | null>(null);

  // A driver change made from an alert re-checks at once, so the alert closes now
  // rather than on the next 30 s sweep.
  const recheck = useCallback(() => {
    void api
      .checkAlerts()
      .catch(() => undefined)
      .finally(() => void qc.invalidateQueries({ queryKey: ALERTS_KEY }));
  }, [qc]);
  const checkAfterAssign = useRef<'idle' | 'waiting' | 'running'>('idle');
  useEffect(() => {
    if (checkAfterAssign.current === 'waiting' && tasksStore.assigning) checkAfterAssign.current = 'running';
    if (checkAfterAssign.current === 'running' && !tasksStore.assigning) {
      checkAfterAssign.current = 'idle';
      recheck();
    }
  }, [tasksStore.assigning, recheck]);

  const doAssign = useCallback(
    (driverId: string) => {
      if (!assignId) return;
      checkAfterAssign.current = 'waiting';
      // Through useTaskActions, not the bare store: a refusal must reach the
      // operator — CANCELLATION_ON_FILE opens the reinstate dialog, anything
      // else (an off-shift driver, say) shows a toast — not vanish silently.
      taskActions.assign([assignId], driverId);
      setAssignId(null);
    },
    [assignId, taskActions],
  );

  const openChangeDriver = useCallback(
    async (id: string) => {
      setCentreOpen(false);
      try {
        // Read now, never from the cache: the window starts on the status the order
        // has, and starting on an old one would send the order back a step.
        await qc.fetchQuery({
          queryKey: ['consignment', id],
          queryFn: () => api.getConsignment(id),
          staleTime: 0,
          retry: false,
        });
        setChangeId(id);
      } catch (err) {
        flash(err instanceof ApiError ? err.message : 'The order could not be loaded. Try again.');
      }
    },
    [flash, qc],
  );

  const openChat = useCallback(
    async (a: Pick<AlertDto, 'driver'>) => {
      const userId = a.driver?.userId;
      if (!userId) {
        flash(`${a.driver?.name ?? 'This driver'} has no app login, so there is no chat.`);
        return;
      }
      const conversation = await openDirect(userId);
      if (!conversation) return; // openDirect already explained why
      setCentreOpen(false);
      setActiveConversationId(conversation.id);
      navigate('/chat');
    },
    [flash, navigate, openDirect, setActiveConversationId],
  );

  const value = useMemo<AlertsValue>(
    () => ({
      open: payload.open,
      resolvedToday: payload.resolvedToday,
      meta: payload.meta,
      loaded: query.isSuccess,
      failed: query.isError,
      nowMs,
      meId,
      busyId,
      pops: shownPops,
      morePops: waitingPops.length - shownPops.length,
      infoPops,
      hidePop,
      holdPop,
      updates: news.completed,
      updatesFailed: updatesQuery.isError && !updatesQuery.data,
      centreOpen,
      setCentreOpen,
      centreTab,
      setCentreTab,
      claim: (a) => run(a.id, () => api.claimAlert(a.id)),
      snooze: (a, minutes) => run(a.id, () => api.snoozeAlert(a.id, minutes)),
      dismiss: (a, reason) => run(a.id, () => api.dismissAlert(a.id, reason)),
      // The optional second argument picks the tab (the task card's "Ops Log").
      // Every existing caller passes only the id and gets the usual first tab.
      openOrder: (id: string, opts?: OpenOrderOptions) => {
        setCentreOpen(false);
        setViewTab(opts?.tab);
        setViewId(id);
      },
      openLiveLocation: (id) => {
        setCentreOpen(false);
        setTrackId(id);
      },
      openAssign: (id) => {
        setCentreOpen(false);
        setAssignId(id);
      },
      openChangeDriver,
      openShiftOf,
      openChat,
    }),
    [
      payload,
      query.isSuccess,
      query.isError,
      nowMs,
      meId,
      busyId,
      shownPops,
      waitingPops,
      infoPops,
      hidePop,
      holdPop,
      news,
      updatesQuery.isError,
      updatesQuery.data,
      centreOpen,
      centreTab,
      run,
      openChangeDriver,
      openShiftOf,
      openChat,
    ],
  );

  return (
    <AlertsContext.Provider value={value}>
      {children}
      <AlertToasts
        shifts={shownShifts}
        moreShifts={shiftNeeds.length - shownShifts.length}
        onHideShift={hideShift}
        onRefuseShift={setRefusing}
      />
      {/* Beside the cards, not in one: a colleague's answer takes the card away, not this window. */}
      {refusing && (
        <ShiftWindows open={{ kind: 'refuse', shift: refusing }} offset={0} onClose={() => setRefusing(null)} />
      )}
      {viewId && (
        <HostedView
          // A different tab asked for while it is open starts the view afresh on it.
          key={viewTab ?? 'default'}
          id={viewId}
          tab={viewTab}
          onClose={closeView}
          onTrack={(id) => setTrackId(id)}
          onEdit={(id) => {
            closeView();
            // The edit card lives on the Consignments page; it opens it from this state.
            // Already on that page: keep its tab and filters (they live in the search string).
            navigate(
              { pathname: '/tasks', search: location.pathname === '/tasks' ? location.search : '' },
              { state: { editTaskId: id } },
            );
          }}
        />
      )}
      {trackId && <HostedTrack id={trackId} onClose={() => setTrackId(null)} />}
      {/* Keyed: another order can be picked in the Alert Centre while one of these is open,
          and what was chosen for the first must not stay for the second. */}
      {assignId && (
        <HostedAssign
          key={assignId}
          id={assignId}
          onClose={() => setAssignId(null)}
          onAssign={doAssign}
          pending={tasksStore.assigning}
        />
      )}
      {changeId && (
        <HostedChangeDriver
          key={changeId}
          id={changeId}
          // Its own only: a slow answer for the first order must not close the window of the second.
          onClose={() => setChangeId((now) => (now === changeId ? null : now))}
          onDone={recheck}
        />
      )}
    </AlertsContext.Provider>
  );
}

/* The existing windows, mounted only while one is open so nothing loads before. */

function HostedView(props: {
  id: string;
  tab?: ViewTaskTab;
  onClose: () => void;
  onTrack: (id: string) => void;
  onEdit: (id: string) => void;
}) {
  const task = useTask(props.id);
  return (
    <ViewTaskModal
      open
      task={task}
      initialTab={props.tab}
      onClose={props.onClose}
      onTrack={props.onTrack}
      onEdit={props.onEdit}
    />
  );
}

function HostedTrack({ id, onClose }: { id: string; onClose: () => void }) {
  const task = useTask(id);
  return <DriverLocationModal open task={task} onClose={onClose} />;
}

function HostedAssign(props: {
  id: string;
  onClose: () => void;
  onAssign: (driverId: string) => void;
  pending: boolean;
}) {
  const task = useTask(props.id);
  const locked =
    task && !canAssignDriver(task.status as TaskStatus)
      ? `This order is ${statusLabel(task.status)}, and a driver can be assigned or swapped here only while it is Unassigned or Assigned. Use Change status to give it another driver.`
      : null;
  return (
    <DriverAssignPopover
      open
      onClose={props.onClose}
      taskCount={1}
      consignmentId={props.id}
      currentDriverId={task?.driverId || null}
      onAssign={props.onAssign}
      pending={props.pending}
      lockedReason={locked}
    />
  );
}

/** A started order gets another driver through Change status, keeping the step it is on. */
function HostedChangeDriver(props: { id: string; onClose: () => void; onDone: () => void }) {
  const task = useTask(props.id);
  const tasks = useMemo(() => (task ? [task] : []), [task]);
  return (
    <ChangeStatusModal
      open
      tasks={tasks}
      initial={task ? { status: task.status as TaskStatus } : undefined}
      onClose={props.onClose}
      onDone={props.onDone}
    />
  );
}

/** Is this order's chat open here already? By the key its Chat tab reads the thread under. */
function isChatOpen(qc: QueryClient, consignmentId: string): boolean {
  const thread = qc.getQueryCache().find({ queryKey: orderChatKey(consignmentId) });
  return (thread?.getObserversCount() ?? 0) > 0;
}
