import { useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { BOARD_LIST_KEY, CONSIGNMENTS_KEY } from '@/store/TasksProvider';
import { api } from '@/lib/api';
import type { ConsignmentDto } from '@/lib/api';
import { detailToTask, summaryToTask } from '@/domain/mappers';
import type { SummaryRow } from '@/domain/mappers';
import { totals, visibleRows } from '@/domain/derive';
import type { TaskFilters } from '@/domain/derive';
import type { BoardFilter } from '@/domain/orderBoard';
import type { Task } from '@/domain/types';

/** What the server filters by; the chip's words are not part of it. */
type ServerFilter = Omit<BoardFilter, 'who'>;

/** Orders per request, and per Load more. The server's ceiling for one page. */
const LIST_PAGE = 500;

interface TaskList {
  tasks: Task[];
  /** Every order the server holds, loaded or not. */
  total: number;
  /** How many pages of LIST_PAGE this answer covers. */
  pages: number;
}

/**
 * The newest `pages` × 500 orders, read one page after the other. In that order an
 * order logged in between can only repeat a row (dropped here by id), never hide one.
 */
async function fetchTaskList(filter: ServerFilter | null, pages: number, signal: AbortSignal): Promise<TaskList> {
  const byId = new Map<string, Task>();
  let total = 0;
  for (let page = 1; page <= pages && !signal.aborted; page++) {
    const res = await api.listConsignments({
      ...filter,
      page,
      pageSize: LIST_PAGE,
      sort: 'createdAt',
      order: 'desc',
    });
    for (const row of res.data as SummaryRow[]) byId.set(row.id, summaryToTask(row));
    total = res.meta.total;
  }
  return { tasks: [...byId.values()], total, pages };
}

const NO_TASKS: Task[] = [];

/**
 * The orders table's data. Read only while the page is open: elsewhere a change
 * just marks it stale, which costs nothing.
 *
 * One query for everything loaded, not one per page: a change during Load more
 * would otherwise cancel it, and the other way round.
 *
 * A board is a list of its own, filtered by the server, because the orders it was
 * counted from need not be among the newest. The page restarts for each one, so
 * `asked` never carries over.
 */
function useTaskList(board: BoardFilter | null) {
  const qc = useQueryClient();
  const filter: ServerFilter | null = board && {
    board: board.board,
    clientId: board.clientId,
    driverId: board.driverId,
    status: board.status,
  };
  const queryKey = filter ? [...BOARD_LIST_KEY, filter] : CONSIGNMENTS_KEY;
  const loadedPages = () => qc.getQueryData<TaskList>(queryKey)?.pages ?? 1;
  // From the cache, so going to the map and back keeps what was loaded.
  const [asked, setAsked] = useState(loadedPages);
  // Read when a fetch starts, whoever starts it: the poll, a change, Load more.
  const pages = useRef(asked);

  const list = useQuery({
    queryKey,
    queryFn: ({ signal }) => fetchTaskList(filter, pages.current, signal),
    // Live updates arrive through DispatchRealtimeProvider (Supabase Realtime).
    // Broadcast is best-effort, so this slow poll is the safety net, not the
    // mechanism; it pauses while the tab is hidden.
    refetchInterval: 90_000,
    refetchIntervalInBackground: false,
    // Coming back shows the last list at once, then refreshes it. Not kept for boards: there can be many.
    ...(filter ? {} : { gcTime: Infinity }),
  });

  const loadMore = () => {
    pages.current = loadedPages() + 1;
    setAsked(pages.current);
    void qc.invalidateQueries({ queryKey, exact: true });
  };

  const loaded = list.data?.pages ?? 1;
  const total = list.data?.total ?? 0;
  return {
    tasks: list.data?.tasks ?? NO_TASKS,
    total,
    loading: list.isLoading,
    error: list.error,
    /** Nothing to show: the first load failed. */
    failed: list.isLoadingError,
    retry: () => void list.refetch(),
    hasMore: loaded * LIST_PAGE < total,
    loadingMore: asked > loaded && list.isFetching,
    loadMoreFailed: asked > loaded && list.isError && !list.isFetching,
    loadMore,
  };
}

/**
 * Derived rows (filtered + sorted) and their totals for the current filters.
 *
 * Filtering stays client-side over the loaded orders: at this volume it is
 * instant, and it means the existing filter/sort code needs no changes. Only a
 * board is filtered by the server, before these.
 */
export function useTasks(filters: TaskFilters, board: BoardFilter | null) {
  const { tasks, ...list } = useTaskList(board);
  const rows = useMemo(() => visibleRows(tasks, filters), [tasks, filters]);
  const sums = useMemo(() => totals(rows), [rows]);
  return { allTasks: tasks, rows, totals: sums, ...list };
}

/**
 * One full consignment, fetched on demand.
 *
 * The list endpoint returns slim rows without items or timeline, so any modal
 * that shows or edits those must ask for the record itself.
 *
 * Deliberately returns null while the detail is in flight rather than falling
 * back to the list row. The card modal seeds its form and items editor from this
 * object, so handing it a partial row first and the real one a moment later would
 * re-seed on arrival and wipe whatever the operator had already typed — and it
 * would leave the items editor empty, which the API rejects on save.
 */
export function useTask(id: string | null) {
  const { data } = useQuery({
    queryKey: ['consignment', id],
    queryFn: () => api.getConsignment(id as string),
    enabled: !!id,
  });

  return useMemo(() => (id && data ? detailToTask(data) : null), [id, data]);
}

/** Only a count goes to 0: an order without one has its chat switched off, and 0 would switch it on. */
const withChatRead = <T extends { chatUnread?: number }>(order: T): T =>
  order.chatUnread ? { ...order, chatUnread: 0 } : order;

/** Takes the unread chat count off an order, in every list and in its window, before the server has answered. */
export function clearChatUnread(qc: QueryClient, id: string): void {
  const boards = qc.getQueryCache().findAll({ queryKey: BOARD_LIST_KEY }).map((q) => q.queryKey);
  for (const queryKey of [CONSIGNMENTS_KEY, ...boards]) {
    const stale = qc.getQueryState(queryKey)?.isInvalidated;
    qc.setQueryData<TaskList>(
      queryKey,
      (old) => old && { ...old, tasks: old.tasks.map((t) => (t.id === id ? withChatRead(t) : t)) },
    );
    // Writing to the cache also marks it fresh. A list that a change made stale while the
    // page was closed (this order's window can be open on the map) has to stay stale.
    if (stale) void qc.invalidateQueries({ queryKey, exact: true, refetchType: 'none' });
  }
  qc.setQueryData<ConsignmentDto>(['consignment', id], (old) => old && withChatRead(old));
}
