import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Query, QueryFilters } from '@tanstack/react-query';
import { useAuth } from '@/state/AuthProvider';
import type { InvoiceDetailDto } from '@/lib/api';
import { ORDER_CHAT_ROOT, orderChatKey } from '@/lib/chatCache';
import { subscribeToDispatch } from '@/lib/mapRealtime';
import { singleFlight } from '@/lib/singleFlight';
import { MAP_DRIVERS_KEY, MAP_PINS_KEY } from '@/features/map/hooks/useMapData';
import { BOARD_LIST_KEY, CONSIGNMENT_QUOTES_KEY, CONSIGNMENTS_KEY, DASHBOARD_KEY } from '@/store/TasksProvider';
import { ALERT_UPDATES_KEY } from '@/store/alertsContext';

/**
 * Keeps the dispatch map AND the Consignments screen current: a status a driver
 * changes on the phone shows here within a couple of seconds, and an order that
 * is open (its window, its proof panel) refreshes too.
 *
 * Mounted app-wide rather than on /map, for three reasons: `removeChannel` is
 * async, so route churn would produce join-while-leaving races; invalidating a
 * query that has no observers is free (TanStack marks it stale without
 * fetching), so an always-on subscription costs nothing and the map is fresh the
 * instant it opens; and a driver-role token failing a private-topic join could
 * retry-loop, so the role gate is needed either way.
 *
 * Renders nothing and holds no state — it only invalidates.
 */

/** Trailing debounce, so an item-heavy edit's burst becomes one refetch. */
const DEBOUNCE_MS = 600;
/** …but never wait longer than this while changes keep arriving. */
const MAX_WAIT_MS = 2_000;

/**
 * What a driver's chat message, or an operator reading it, alters: the unread
 * badge in the order list, and the pop-up.
 *
 * The order list is `exact`: other queries under ['consignments', …] are the
 * nearest-driver ranking and the road line, which are paid Google Routes calls
 * and must not refetch on every status change.
 */
const CHAT_LISTS: QueryFilters[] = [
  { queryKey: CONSIGNMENTS_KEY, exact: true },
  { queryKey: BOARD_LIST_KEY },
  // Holds the unread messages, and today's completed pickups and deliveries.
  { queryKey: ALERT_UPDATES_KEY },
];

/** What a change to an order can alter. */
const LISTS: QueryFilters[] = [
  ...CHAT_LISTS,
  { queryKey: DASHBOARD_KEY },
  { queryKey: MAP_PINS_KEY },
  { queryKey: MAP_DRIVERS_KEY },
  // A planned route's stop statuses and progress follow its orders. Its read
  // never calls Google (the line is saved), so refetching it here is free.
  { queryKey: ['routes'] },
];

/**
 * Queries about one order, as [root, id, …]. A note insert or close-out fires the
 * same signal as any order change (the trigger on consignment_notes), so the Ops
 * Log is here too. A new driver or status opens or closes the order's chat.
 */
const ORDER_KEYS: readonly unknown[] = ['consignment', 'pod', 'consignment-notes', ORDER_CHAT_ROOT];
/** More changed orders than this, and every open order is read again: there are only a few. */
const ONE_BY_ONE = 50;

export function DispatchRealtimeProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { user } = useAuth();

  // Drivers are not dispatchers; the Postgres policy would refuse the join.
  const isOps = user.role === 'operator' || user.role === 'admin';

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const firstAt = useRef<number | null>(null);
  /** Orders named since the last refresh, so only those detail views refetch. */
  const changed = useRef<Set<string>>(new Set());

  const chatTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Orders whose chat moved since the last chat refresh: the thread, and the unread count. */
  const threads = useRef<Set<string>>(new Set());
  const badges = useRef<Set<string>>(new Set());

  /** Whether the next refresh is for an order, or for chat messages alone. */
  const ordersMoved = useRef(false);

  /** One read at a time: a change during a refresh gets exactly one more, after it. */
  const refreshLists = useMemo(
    () =>
      singleFlight(async () => {
        const lists = ordersMoved.current ? LISTS : CHAT_LISTS;
        ordersMoved.current = false;
        // A list still on its first load is not restarted by an invalidation, and
        // that load may have read before this change: ask again once it is in.
        const firstLoads = lists.flatMap((f) => qc.getQueryCache().findAll({ ...f, type: 'active' })).filter(
          (q) => q.state.data === undefined && q.state.fetchStatus === 'fetching',
        );
        await Promise.all(lists.map((f) => qc.invalidateQueries(f)));
        await Promise.all(firstLoads.map((q) => qc.invalidateQueries({ queryKey: q.queryKey, exact: true })));
      }),
    [qc],
  );

  /** `all` after a (re)join, when there is no telling what was missed. */
  const invalidateNow = useCallback(
    (all = false) => {
      timer.current = null;
      firstAt.current = null;
      const ids = changed.current;
      changed.current = new Set();

      ordersMoved.current = true;
      refreshLists();
      // An invoice marks the jobs that are no longer Delivered. Only one that holds
      // a changed order is read again, because it is a heavy read.
      void qc.invalidateQueries({
        queryKey: ['invoice'],
        predicate: ({ state }) =>
          all ||
          !!(state.data as InvoiceDetailDto | undefined)?.lines.some((l) => ids.has(l.consignment.id)),
      });
      // One pass over the cache, because a block can name hundreds of orders.
      const every = all || ids.size > ONE_BY_ONE;
      const about = (roots: readonly unknown[]) => (q: Query) =>
        roots.includes(q.queryKey[0]) && (every || ids.has(q.queryKey[1] as string));
      void qc.invalidateQueries({ predicate: about(ORDER_KEYS) });
      /*
       * An order's quotes (its lock, "changed since quote", price log) follow the
       * order, but are only marked stale: the next View/Edit open refetches them.
       * Not refetched in place, because this fires ~600 ms after an order save —
       * often while the Edit window is still saving a quote version — and a read
       * that started before that save committed would land after it and overwrite
       * the saved answer the window writes into this key.
       */
      void qc.invalidateQueries({ predicate: about(CONSIGNMENT_QUOTES_KEY), refetchType: 'none' });
    },
    [qc, refreshLists],
  );

  /**
   * Trailing only — no leading edge. A refetch fired the instant a change
   * arrives can beat the write's own visibility and cache a stale result.
   */
  const scheduleInvalidate = useCallback(() => {
    const now = Date.now();
    if (firstAt.current === null) firstAt.current = now;
    if (timer.current) clearTimeout(timer.current);

    const elapsed = now - firstAt.current;
    const wait = Math.max(0, Math.min(DEBOUNCE_MS, MAX_WAIT_MS - elapsed));
    timer.current = setTimeout(() => invalidateNow(), wait);
  }, [invalidateNow]);

  /** Apart from the above: a message must not refetch the map, the routes or the order's other queries. */
  const refreshChats = useCallback(() => {
    chatTimer.current = null;
    for (const id of threads.current) void qc.invalidateQueries({ queryKey: orderChatKey(id) });
    if (badges.current.size > 0) refreshLists();
    // `exact`: the order's documents sit under the same key and did not change.
    for (const id of badges.current) void qc.invalidateQueries({ queryKey: ['consignment', id], exact: true });
    threads.current.clear();
    badges.current.clear();
  }, [qc, refreshLists]);

  useEffect(() => {
    if (!isOps) return;

    const unsubscribe = subscribeToDispatch({
      onChange: (change) => {
        for (const id of change.ids ?? [change.id]) changed.current.add(id);
        scheduleInvalidate();
      },
      onChatChange: ({ id, op }) => {
        if (op !== 'read') threads.current.add(id);
        if (op !== 'staff') badges.current.add(id);
        chatTimer.current ??= setTimeout(refreshChats, DEBOUNCE_MS);
      },
      // Reconnect after a sleep or a dropped socket: refetch immediately rather
      // than waiting for the next change, which may never come.
      onSubscribed: () => invalidateNow(true),
    });

    return () => {
      unsubscribe();
      if (timer.current) {
        clearTimeout(timer.current);
        timer.current = null;
      }
      if (chatTimer.current) {
        clearTimeout(chatTimer.current);
        chatTimer.current = null;
      }
    };
  }, [isOps, scheduleInvalidate, invalidateNow, refreshChats]);

  return <>{children}</>;
}
