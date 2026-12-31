/**
 * Tasks screen orchestrator: page tabs + filters + toolbar + table, and the routing
 * of every modal/popover. Tab/filters/sort live in the URL (useTaskFilters); selection
 * and which modal is open are local UI state.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Icon, Popover, SplitButton, Tabs } from '@/ui';
import { useToast } from '@/components/Toast';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { TASK_TABS, TAB_LABELS, TAB_STATUSES, canAssignDriver, statusLabel } from '@/domain/status';
import { boardLabel } from '@/domain/orderBoard';
import type { OverrideResultDto, RouteDto } from '@/lib/api';
import type { TaskFormValues } from '@/domain/schemas';
import type { Task, TaskItem } from '@/domain/types';
import { NO_FILTERS, matchColumns } from './columnFilters';
import type { ColumnFilters } from './columnFilters';
import { useTaskFilters } from './hooks/useTaskFilters';
import { useTask, useTasks } from './hooks/useTasks';
import { useSelection } from './hooks/useSelection';
import { useTableColumns } from './hooks/useTableColumns';
import { useTaskActions } from './hooks/useTaskActions';
import { useDrivers } from './hooks/useDrivers';
import { useTasksStore } from '@/store/TasksProvider';
import { TaskToolbar } from './components/TaskToolbar';
import type { OpsFilter, ToolbarActions } from './components/TaskToolbar';
import { TaskTable } from './components/TaskTable';
import { TablePager } from './components/TablePager';
import { OlderOrders } from './components/OlderOrders';
import type { ColumnHandlers } from './components/taskColumns';
import { DateFilterMenu } from './components/DateFilterMenu';
import { ActiveTasksFilterMenu } from './components/ActiveTasksFilterMenu';
import { DriverAssignPopover } from './components/DriverAssignPopover';
import { ChangeStatusModal } from './components/ChangeStatusModal';
import { TaskCardModal } from './components/TaskCardModal';
import { NewConsignmentCard } from './components/NewConsignmentCard';
import { ViewTaskModal } from './components/ViewTaskModal';
import { DriverLocationModal } from './components/DriverLocationModal';
import { TableSettingsModal } from './components/TableSettingsModal';
import { SearchPanel } from './components/SearchPanel';
import { ImportDialog } from './import/ImportDialog';
import { CreateRouteModal } from '@/features/map/CreateRouteModal';
import { taskToRoutable } from '@/features/map/state/routePlan';
import { QuickQuoteModal } from '@/features/quotes/QuickQuoteModal';
import type { QuoteHandoff } from '@/features/quotes/quoteDraft';

const TAB_ITEMS = TASK_TABS.map((t) => ({ value: t, label: TAB_LABELS[t] }));

/** Rows on screen at once. */
const TABLE_PAGE = 100;

/** Client-side Ops Log filter over the loaded rows (the row summary comes with the list). */
const matchesOpsFilter = (t: Task, f: OpsFilter) =>
  f === 'any' || (f === 'open' ? (t.opsLog?.openActions ?? 0) > 0 : t.opsLog?.cancellation != null);

/** The tasks as the list has them now; one that is not in it stays as it was. */
function asLoadedNow(tasks: Task[] | null | undefined, allTasks: Task[]): Task[] {
  if (!tasks) return [];
  const loaded = new Map(allTasks.map((t) => [t.id, t]));
  return tasks.map((t) => loaded.get(t.id) ?? t);
}

/**
 * A list opened from the dashboard is another list: with a key of its own the page starts
 * afresh, so ticked orders, column filters and page counts never carry over.
 */
export function TasksPage() {
  const { board } = useTaskFilters();
  const list = board ? [board.board, board.clientId, board.driverId, board.status].join('|') : 'all';
  return <Consignments key={list} />;
}

function Consignments() {
  const { flash } = useToast();
  const {
    filters,
    board,
    clearBoard,
    setTab,
    setTableQ,
    setDatePreset,
    setDate,
    setTimeWindow,
    setStatus,
    setType,
    setDriver,
    clearChecklists,
    setSort,
  } = useTaskFilters();
  const list = useTasks(filters, board);
  const { allTasks, rows: loadedRows, totals: loadedTotals } = list;
  // Ops Log filter: local and client-side, over whatever the tab and filters
  // loaded — every list row already carries its Ops Log summary.
  const [opsFilter, setOpsFilter] = useState<OpsFilter>('any');
  // The filter row under the table's headers: local too, and only for the columns on
  // screen, so a hidden box never narrows the list. A phone has no such row.
  const phone = useMediaQuery(PHONE_QUERY);
  const columns = useTableColumns();
  const [columnFilters, setColumnFilters] = useState<ColumnFilters>(NO_FILTERS);
  const rows = useMemo(
    () =>
      loadedRows.filter(
        (t) => matchesOpsFilter(t, opsFilter) && (phone || matchColumns(t, columnFilters, columns.visibleKeys)),
      ),
    [loadedRows, opsFilter, phone, columnFilters, columns.visibleKeys],
  );
  const totals = useMemo(() => ({ ...loadedTotals, count: rows.length }), [loadedTotals, rows.length]);
  const onColumnFilter = useCallback(
    (key: string, value: string) => setColumnFilters((f) => ({ ...f, [key]: value })),
    [],
  );
  const selection = useSelection();

  // The table shows one page of the matching rows; the selection and Select all
  // cover every page.
  const [page, setPage] = useState(1);
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => setPage(1), [filters, opsFilter, columnFilters]);
  const pageCount = Math.max(1, Math.ceil(rows.length / TABLE_PAGE));
  const shownPage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => rows.slice((shownPage - 1) * TABLE_PAGE, shownPage * TABLE_PAGE),
    [rows, shownPage],
  );
  const onPage = (next: number) => {
    setPage(next);
    if (tableRef.current) tableRef.current.scrollTop = 0;
  };

  const actions = useTaskActions();

  // Modal / popover state.
  const [cardId, setCardId] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  // Which tab the order view opens on; undefined keeps the view's own default.
  const [viewTab, setViewTab] = useState<'opsLog' | 'chat' | undefined>(undefined);
  const [trackId, setTrackId] = useState<string | null>(null);
  // The orders the Change status window is open for: one from a row or the card,
  // or the whole selection from the bulk bar.
  const [statusFor, setStatusFor] = useState<{ tasks: Task[]; bulk: boolean } | null>(null);
  // The selection the Assign & route window is open for.
  const [routeFor, setRouteFor] = useState<Task[] | null>(null);
  const [showNewTask, setShowNewTask] = useState(false);
  // The split button's arrow menu, and the Excel import it opens.
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showTableSettings, setShowTableSettings] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignTaskId, setAssignTaskId] = useState<string | null>(null); // null = bulk

  // Quick quote, and the quote it hands to the New consignment window.
  const [quickQuoteOpen, setQuickQuoteOpen] = useState(false);
  const [quickQuoteId, setQuickQuoteId] = useState<string | null>(null);
  const [handoff, setHandoff] = useState<QuoteHandoff | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  // The SplitButton and the keyboard shortcut toggle `showNewTask` directly and
  // bypass the card's onClose, so the handoff is cleared on any close.
  useEffect(() => {
    if (!showNewTask) setHandoff(null);
  }, [showNewTask]);

  // Finance → Quotes opens a saved quick quote here through navigation state.
  // Consumed once, then cleared so a refresh or Back does not reopen it.
  useEffect(() => {
    const id = (location.state as { quickQuoteId?: unknown } | null)?.quickQuoteId;
    if (typeof id !== 'string' || !id) return;
    setQuickQuoteId(id);
    setQuickQuoteOpen(true);
    // Keeps the search string: the tab and filters live in it.
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // An alert's order view (opened from any page) hands Edit over here, because
  // the edit card lives on this page. Keyed on the state so it also works when
  // this page is already open.
  useEffect(() => {
    const id = (location.state as { editTaskId?: unknown } | null)?.editTaskId;
    if (typeof id !== 'string' || !id) return;
    setCardId(id);
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.state]);

  const openQuickQuote = () => {
    setQuickQuoteId(null);
    setQuickQuoteOpen(true);
  };
  const closeQuickQuote = () => {
    setQuickQuoteOpen(false);
    setQuickQuoteId(null);
  };
  const createOrderFromQuote = (h: QuoteHandoff) => {
    closeQuickQuote();
    setHandoff(h);
    setShowNewTask(true);
  };

  const byId = useCallback((id: string | null) => (id ? allTasks.find((t) => t.id === id) ?? null : null), [allTasks]);

  // Clear selection whenever the tab changes, and the column filters: what was picked
  // in one tab would leave another empty.
  useEffect(() => {
    selection.clear();
    setColumnFilters(NO_FILTERS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.tab]);

  // An order that left the board can no longer be seen, so no bulk action may reach it.
  useEffect(() => {
    if (!board || selection.selected.length === 0) return;
    const here = new Set(allTasks.map((t) => t.id));
    const still = selection.selected.filter((id) => here.has(id));
    if (still.length < selection.selected.length) selection.set(still);
  }, [board, allTasks, selection]);

  const needSelection = useCallback(() => flash('Select one or more tasks first'), [flash]);

  /* ---------------------------------------------------------- Change status */
  const openStatus = useCallback((task: Task | null) => {
    if (task) setStatusFor({ tasks: [task], bulk: false });
  }, []);

  // Looked up in everything loaded, not in `rows`: a filter or a search narrows
  // the table without clearing the selection.
  const selectedTasks = useCallback(
    (ids: string[]) => {
      const chosen = new Set(ids);
      const tasks = allTasks.filter((t) => chosen.has(t.id));
      const gone = chosen.size - tasks.length;
      if (gone > 0) flash(`${gone} selected ${gone === 1 ? 'order is' : 'orders are'} no longer in the list and left out`);
      return tasks;
    },
    [allTasks, flash],
  );
  const openBulkStatus = useCallback(
    (ids: string[]) => {
      const tasks = selectedTasks(ids);
      if (tasks.length) setStatusFor({ tasks, bulk: true });
    },
    [selectedTasks],
  );

  // The orders as the list has them now. One that left the list meanwhile, or was
  // opened from the card without ever being in it, stays as it was when opened.
  // On a board one order leaves the list as soon as it is delivered, so it is then read by itself.
  const statusId = board && statusFor && !statusFor.bulk ? statusFor.tasks[0].id : null;
  const statusLeft = useTask(byId(statusId) ? null : statusId);
  const statusTasks = useMemo(
    () => (statusLeft ? [statusLeft] : asLoadedNow(statusFor?.tasks, allTasks)),
    [statusLeft, statusFor, allTasks],
  );

  // The orders that failed stay selected, so they can be tried again.
  const onStatusDone = (result: OverrideResultDto) => {
    if (statusFor?.bulk) selection.set(result.failed.map((f) => f.id));
  };

  /* --------------------------------------------------------- Assign & route */
  const openRoute = useCallback(
    (ids: string[]) => {
      const tasks = selectedTasks(ids);
      if (tasks.length) setRouteFor(tasks);
    },
    [selectedTasks],
  );
  const routeOrders = useMemo(() => asLoadedNow(routeFor, allTasks).map(taskToRoutable), [routeFor, allTasks]);

  // On to the map, because the route is not sent yet and Send is only there.
  const onRouteDone = (route: RouteDto) => {
    setRouteFor(null);
    selection.clear();
    navigate(`/map?${new URLSearchParams({ tab: 'drivers', driver: route.driver.id, route: route.id })}`);
  };

  /* ----------------------------------------------------------- Row handlers */
  const openAssign = useCallback((taskId: string | null) => {
    setAssignTaskId(taskId);
    setAssignOpen(true);
  }, []);

  // Both set together, so the view opens straight onto the asked-for tab.
  const openView = useCallback((id: string, tab?: 'opsLog' | 'chat') => {
    setViewTab(tab);
    setViewId(id);
  }, []);
  const closeView = useCallback(() => {
    setViewId(null);
    setViewTab(undefined);
  }, []);

  const handlers: ColumnHandlers = useMemo(
    () => ({
      onView: (id) => openView(id),
      onOpenOpsLog: (task) => openView(task.id, 'opsLog'),
      onOpenChat: (task) => openView(task.id, 'chat'),
      onAssign: (id) => openAssign(id),
      onChangeStatus: (id) => openStatus(byId(id)),
      onEdit: (id) => setCardId(id),
      onSort: setSort,
      sortKey: filters.sortKey,
      sortDir: filters.sortDir,
      onOpenTableSettings: () => setShowTableSettings(true),
    }),
    [openView, openAssign, openStatus, byId, setSort, filters.sortKey, filters.sortDir],
  );

  // A selection hidden by the new filter would still be acted on by the bulk
  // bar, so changing the filter clears it — the same rule as a tab change.
  const onOpsFilterChange = (f: OpsFilter) => {
    setOpsFilter(f);
    selection.clear();
  };

  /* ------------------------------------------------------- Toolbar handlers */
  const toolbarActions: ToolbarActions = useMemo(
    () => ({
      onNewTask: () => setShowNewTask((s) => !s),
      onAssign: () => (selection.selected.length ? openAssign(null) : needSelection()),
      onRoute: () => (selection.selected.length ? openRoute(selection.selected) : needSelection()),
      onChangeStatus: () => (selection.selected.length ? openBulkStatus(selection.selected) : needSelection()),
      onTableSettings: () => setShowTableSettings(true),
      onEditFirst: () => (pageRows.length ? setCardId(pageRows[0].id) : needSelection()),
      onClearSelection: selection.clear,
    }),
    [selection, openAssign, openRoute, openBulkStatus, needSelection, pageRows],
  );

  /* --------------------------------------------------------- Selection: all */
  const allChecked = useMemo<boolean | 'indeterminate'>(() => {
    const chosen = new Set(selection.selected);
    const picked = rows.filter((r) => chosen.has(r.id)).length;
    if (picked === 0) return false;
    return picked === rows.length ? true : 'indeterminate';
  }, [rows, selection.selected]);
  const onToggleAll = useCallback(() => {
    selection.set(allChecked === true ? [] : rows.map((r) => r.id));
  }, [rows, selection, allChecked]);

  const drivers = useDrivers();
  const { assigning } = useTasksStore();

  /* ----------------------------------------------------------------- Assign */
  // An order a colleague has just assigned leaves the board, and the window has to notice.
  const assignLeft = useTask(board && assignOpen && !byId(assignTaskId) ? assignTaskId : null);
  const assignTask = byId(assignTaskId) ?? assignLeft;
  const assignCount = assignTaskId ? 1 : selection.selected.length;
  // Tasks carry the driver's NAME for display; the popover selects by id, so
  // resolve it through the roster.
  const currentDriverId = assignTask?.driverAssigned
    ? (drivers.find((d) => d.name === assignTask.driver)?.id ?? null)
    : null;
  // The picker still opens on a moving order, but cannot assign: the server would
  // refuse anyway, and saying why up front beats an error after the click.
  const assignLocked =
    assignTask && !canAssignDriver(assignTask.status)
      ? `This order is ${statusLabel(assignTask.status)}, and a driver can be assigned or swapped here only while it is Unassigned or Assigned. Use Change status to give it another driver.`
      : null;
  const doAssign = (driverId: string) => {
    const ids = assignTaskId ? [assignTaskId] : selection.selected;
    if (ids.length) actions.assign(ids, driverId);
    else needSelection();
    setAssignOpen(false);
    if (!assignTaskId) selection.clear();
  };

  /* ------------------------------------------------------------------- Card */
  // Fetched in full, not taken from the list: the grid rows carry no items and
  // no timeline, so a summary here would show an itemless order and then fail
  // to save.
  const cardTask = useTask(cardId);
  const onCardSave = (id: string, values: TaskFormValues, items: TaskItem[], editReason?: string) =>
    actions.update(id, values, items, editReason);

  /* --------------------------------------------------------------- New task */
  const onCreate = async (values: TaskFormValues, items: TaskItem[]) => {
    // On failure the card stays open with the operator's input intact.
    const task = await actions.create(values, items);
    // Completed, Failed and Cancelled cannot show it, so on to where it is. Not from a board:
    // leaving one restarts the page, and this window can still have a quote to save.
    if (task && !board && !TAB_STATUSES[filters.tab].includes(task.status)) setTab('active');
    return task;
  };

  // Same reason: the read-only view shows items and history.
  const viewTask = useTask(viewId);
  // The map needs the detail record too — the grid row carries no driver id.
  const trackTask = useTask(trackId);

  // Search has filters of its own.
  const controls = filters.tab !== 'search' && (
    <>
      {board && (
        <span className="inline-flex h-[34px] max-w-full items-center gap-1 rounded-[6px] border border-primary pr-1 pl-3 text-sm font-medium text-primary">
          <span className="truncate">{boardLabel(board)}</span>
          <button
            type="button"
            aria-label={`Remove filter ${boardLabel(board)}`}
            className="grid size-6 shrink-0 cursor-pointer place-items-center rounded-[4px] outline-none hover:bg-accent-tint focus-visible:ring-2 focus-visible:ring-ring/50"
            onClick={clearBoard}
          >
            <Icon name="x" size={14} />
          </button>
        </span>
      )}
      <DateFilterMenu
        dateFilter={filters.dateFilter}
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        timeFrom={filters.timeFrom}
        timeTo={filters.timeTo}
        onPreset={setDatePreset}
        onPickDate={setDate}
        onTime={setTimeWindow}
      />
      <ActiveTasksFilterMenu
        statuses={TAB_STATUSES[filters.tab]}
        fStatus={filters.fStatus}
        fType={filters.fType}
        fDriver={filters.fDriver}
        onStatus={setStatus}
        onType={setType}
        onDriver={setDriver}
        onClear={clearChecklists}
      />
      <Button variant="utility" leadingIcon={<Icon name="note" size={15} />} onClick={openQuickQuote}>
        Quick quote
      </Button>
      <Popover
        open={newMenuOpen}
        onClose={() => setNewMenuOpen(false)}
        align="right"
        width={200}
        trigger={
          <SplitButton
            onMain={() => {
              setNewMenuOpen(false);
              setShowNewTask((s) => !s);
            }}
            onToggle={() => setNewMenuOpen((o) => !o)}
            leadingPlus
          >
            New consignment
          </SplitButton>
        }
      >
        <div className="py-1">
          <button
            type="button"
            className="flex w-full items-center px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent"
            onClick={() => {
              setNewMenuOpen(false);
              setShowNewTask(true);
            }}
          >
            New consignment
          </button>
          <button
            type="button"
            className="flex w-full items-center px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent"
            onClick={() => {
              setNewMenuOpen(false);
              setShowImport(true);
            }}
          >
            Import from Excel
          </button>
        </div>
      </Popover>
    </>
  );

  return (
    <div className={cn('flex h-full flex-col', !phone && 'p-2 max-[1439px]:p-1')}>
      {/* On a computer, one white panel holds the tabs, the toolbar and the table. */}
      <div className={cn('flex min-h-0 flex-1 flex-col', !phone && 'rounded-md bg-card px-6 max-[1439px]:px-4')}>
        {phone ? (
          <>
            <div className="flex items-baseline gap-3 px-4 pt-4 pb-2">
              <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">Consignments</h1>
              <span className="font-mono text-[11px] text-muted-foreground">
                <b className="font-semibold text-foreground">{rows.length}</b> shown
              </span>
            </div>
            {/* The tabs (scrolling sideways), then the filters. */}
            <div className="flex flex-col border-b sm:flex-row sm:items-end sm:justify-between sm:pr-4">
              <div className="min-w-0 flex-1 overflow-x-auto">
                <Tabs value={filters.tab} onChange={setTab} items={TAB_ITEMS} />
              </div>
              {controls && (
                <div className="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-0 sm:pt-0 sm:pl-3">{controls}</div>
              )}
            </div>
          </>
        ) : (
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 border-b">
            <h1 className="sr-only">Consignments</h1>
            <Tabs underline value={filters.tab} onChange={setTab} items={TAB_ITEMS} />
            {controls && <div className="ix-tab-actions flex flex-wrap items-center gap-2 py-2">{controls}</div>}
          </div>
        )}

        {filters.tab === 'search' ? (
          <div className={phone ? 'contents' : '-mx-4 min-h-0 flex-1 overflow-auto'}>
            <SearchPanel onView={(id) => openView(id)} />
          </div>
        ) : (
          <>
            <TaskToolbar
              phone={phone}
              selectedCount={selection.selected.length}
              totals={totals}
              tableQ={filters.tableQ}
              onTableQ={setTableQ}
              actions={toolbarActions}
              opsFilter={opsFilter}
              onOpsFilterChange={onOpsFilterChange}
              older={
                <OlderOrders
                  loaded={allTasks.length}
                  total={list.total}
                  hasMore={list.hasMore}
                  loadingMore={list.loadingMore}
                  loadMoreFailed={list.loadMoreFailed}
                  onLoadMore={list.loadMore}
                />
              }
            />
            <div
              ref={tableRef}
              className={cn(
                'min-h-0 flex-1 overflow-auto',
                // The scrollbar stands in the panel's margin, so the table keeps the toolbar's right edge.
                phone ? 'p-2 sm:p-4' : '-mr-[15px] pb-2 [scrollbar-gutter:stable]',
              )}
            >
              {board && list.failed ? (
                <div className="flex flex-col items-center gap-3 py-10">
                  <p role="alert" className="text-sm text-muted-foreground">
                    Could not load these orders
                  </p>
                  <Button variant="utility" size="sm" onClick={list.retry}>
                    Try again
                  </Button>
                </div>
              ) : (
                <TaskTable
                  phone={phone}
                  rows={pageRows}
                  visibleKeys={columns.visibleKeys}
                  selected={selection.selected}
                  onToggleRow={selection.toggle}
                  onToggleAll={onToggleAll}
                  allChecked={allChecked}
                  emptyText={list.loading ? 'Loading…' : 'No tasks found'}
                  handlers={handlers}
                  filterRows={loadedRows}
                  columnFilters={columnFilters}
                  onColumnFilter={onColumnFilter}
                />
              )}
              <TablePager
                page={shownPage}
                pageCount={pageCount}
                count={rows.length}
                pageSize={TABLE_PAGE}
                onPage={onPage}
              />
            </div>
          </>
        )}
      </div>

      {/* Modals & popovers */}
      {filters.tab !== 'search' && (
        <NewConsignmentCard
          open={showNewTask}
          onClose={() => setShowNewTask(false)}
          onCreate={onCreate}
          handoff={handoff}
        />
      )}
      {showImport && <ImportDialog onClose={() => setShowImport(false)} />}
      <DriverAssignPopover
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        taskCount={assignCount}
        // null for a bulk assign, which is what switches the ranking and map off:
        // several orders have no single pickup to measure against.
        consignmentId={assignTaskId}
        currentDriverId={currentDriverId}
        onAssign={doAssign}
        pending={assigning}
        lockedReason={assignLocked}
      />
      <ChangeStatusModal
        open={!!statusFor}
        tasks={statusTasks}
        onClose={() => setStatusFor(null)}
        onDone={onStatusDone}
      />
      <CreateRouteModal
        open={!!routeFor}
        orders={routeOrders}
        onClose={() => setRouteFor(null)}
        onDone={onRouteDone}
      />
      <TaskCardModal
        open={!!cardId}
        task={cardTask}
        onClose={() => setCardId(null)}
        onSave={onCardSave}
        onChangeStatus={(id) => {
          setCardId(null);
          // The card opens orders the list does not hold (Search, an alert, a link).
          openStatus(byId(id) ?? cardTask);
        }}
      />
      <DriverLocationModal
        open={!!trackId}
        task={trackTask}
        onClose={() => setTrackId(null)}
      />
      <ViewTaskModal
        open={!!viewId}
        task={viewTask}
        initialTab={viewTab}
        onClose={closeView}
        onTrack={(id) => setTrackId(id)}
        onEdit={(id) => {
          closeView();
          setCardId(id);
        }}
      />
      <QuickQuoteModal
        open={quickQuoteOpen}
        onClose={closeQuickQuote}
        onCreateOrder={createOrderFromQuote}
        initialQuoteId={quickQuoteId}
      />
      <TableSettingsModal
        open={showTableSettings}
        onClose={() => setShowTableSettings(false)}
        order={columns.order}
        visible={columns.visible}
        toggle={columns.toggle}
        reset={columns.reset}
        move={columns.move}
      />
    </div>
  );
}
