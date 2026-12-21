/**
 * Tasks screen orchestrator: page tabs + filters + toolbar + table, and the routing
 * of every modal/popover. Tab/filters/sort live in the URL (useTaskFilters); selection
 * and which modal is open are local UI state.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, ConfirmDialog, Icon, Popover, SplitButton, Tabs } from '@/ui';
import { useToast } from '@/components/Toast';
import { TASK_TABS, TAB_LABELS, canAssignDriver, statusLabel } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import type { TaskFormValues } from '@/domain/schemas';
import type { Task, TaskItem } from '@/domain/types';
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
import { QuickQuoteModal } from '@/features/quotes/QuickQuoteModal';
import type { QuoteHandoff } from '@/features/quotes/quoteDraft';

const TAB_ITEMS = TASK_TABS.map((t) => ({ value: t, label: TAB_LABELS[t] }));

/** Client-side Ops Log filter over the loaded rows (the row summary comes with the list). */
const matchesOpsFilter = (t: Task, f: OpsFilter) =>
  f === 'any' || (f === 'open' ? (t.opsLog?.openActions ?? 0) > 0 : t.opsLog?.cancellation != null);

export function TasksPage() {
  const { flash } = useToast();
  const {
    filters,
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
  const { allTasks, rows: loadedRows, totals: loadedTotals } = useTasks(filters);
  // Ops Log filter: local and client-side, over whatever the tab and filters
  // loaded — every list row already carries its Ops Log summary.
  const [opsFilter, setOpsFilter] = useState<OpsFilter>('any');
  const rows = useMemo(
    () => (opsFilter === 'any' ? loadedRows : loadedRows.filter((t) => matchesOpsFilter(t, opsFilter))),
    [loadedRows, opsFilter],
  );
  const totals = useMemo(
    () => (opsFilter === 'any' ? loadedTotals : { ...loadedTotals, count: rows.length }),
    [loadedTotals, opsFilter, rows.length],
  );
  const selection = useSelection();
  const columns = useTableColumns();
  const actions = useTaskActions();

  // Modal / popover state.
  const [cardId, setCardId] = useState<string | null>(null);
  const [viewId, setViewId] = useState<string | null>(null);
  // Which tab the order view opens on; undefined keeps the view's own default.
  const [viewTab, setViewTab] = useState<'opsLog' | undefined>(undefined);
  const [trackId, setTrackId] = useState<string | null>(null);
  const [statusId, setStatusId] = useState<string | null>(null);
  const [showNewTask, setShowNewTask] = useState(false);
  // The split button's arrow menu, and the Excel import it opens.
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showTableSettings, setShowTableSettings] = useState(false);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignTaskId, setAssignTaskId] = useState<string | null>(null); // null = bulk
  const [unassignConfirmOpen, setUnassignConfirmOpen] = useState(false);
  const [unassignBusy, setUnassignBusy] = useState(false);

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

  // Clear selection whenever the tab changes.
  useEffect(() => {
    selection.clear();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.tab]);

  const needSelection = useCallback(() => flash('Select one or more tasks first'), [flash]);

  /* ----------------------------------------------------------- Row handlers */
  const openAssign = useCallback((taskId: string | null) => {
    setAssignTaskId(taskId);
    setAssignOpen(true);
  }, []);

  // Both set together, so the view opens straight onto the asked-for tab.
  const openView = useCallback((id: string, tab?: 'opsLog') => {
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
      onAssign: (id) => openAssign(id),
      onChangeStatus: (id) => setStatusId(id),
      onEdit: (id) => setCardId(id),
      onSort: setSort,
      sortKey: filters.sortKey,
      sortDir: filters.sortDir,
      onOpenTableSettings: () => setShowTableSettings(true),
    }),
    [openView, openAssign, setSort, filters.sortKey, filters.sortDir],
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
      onUnassign: () => (selection.selected.length ? setUnassignConfirmOpen(true) : needSelection()),
      onTableSettings: () => setShowTableSettings(true),
      onEditFirst: () => (rows.length ? setCardId(rows[0].id) : needSelection()),
      onClearSelection: selection.clear,
    }),
    [selection, openAssign, needSelection, rows],
  );

  /* --------------------------------------------------------- Selection: all */
  const onToggleAll = useCallback(() => {
    const ids = rows.map((r) => r.id);
    const allSelected = ids.length > 0 && ids.every((id) => selection.selected.includes(id));
    selection.set(allSelected ? [] : ids);
  }, [rows, selection]);

  const drivers = useDrivers();
  const { assigning } = useTasksStore();

  /* ----------------------------------------------------------------- Assign */
  const assignTask = byId(assignTaskId);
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
      ? `This order is ${statusLabel(assignTask.status)}, so its driver can no longer be changed. A driver can be assigned or swapped only while the order is Unassigned or Assigned.`
      : null;
  const doAssign = (driverId: string) => {
    const ids = assignTaskId ? [assignTaskId] : selection.selected;
    actions.assign(ids, driverId);
    setAssignOpen(false);
    if (!assignTaskId) selection.clear();
  };

  /* ---------------------------------------------------------- Change status */
  const statusTask = byId(statusId);
  const doChangeStatus = (status: TaskStatus) => {
    if (statusId) void actions.changeStatus(statusId, status);
    setStatusId(null);
  };
  // Offered only while the order is still Assigned: once a driver has started,
  // the server refuses to take the job back.
  const statusUnassign =
    statusTask && statusTask.status === 'ASSIGNED'
      ? {
          driverName: statusTask.driverAssigned ? statusTask.driver : null,
          // Through the bulk endpoint so a refusal (e.g. the driver already
          // started) comes back as a message the modal shows inline; the modal
          // closes itself on success.
          onUnassign: async () => {
            const r = await actions.unassignMany([statusTask.id]);
            if (r.counts.failed > 0) throw new Error(r.failed[0]?.message ?? 'Could not unassign');
          },
        }
      : undefined;

  /* -------------------------------------------------------- Bulk unassign */
  const unassignCount = selection.selected.length;
  const doUnassignMany = async () => {
    const ids = selection.selected;
    if (!ids.length) return;
    setUnassignBusy(true);
    try {
      const { counts, failed } = await actions.unassignMany(ids);
      const skipped = failed.length
        ? ` · ${counts.failed} skipped: ${failed.map((f) => `${f.orderNo ?? f.id} (${f.message})`).join('; ')}`
        : '';
      flash(`${counts.unassigned} unassigned${skipped}`);
      selection.clear();
    } catch (e) {
      flash(`Could not unassign: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUnassignBusy(false);
      setUnassignConfirmOpen(false);
    }
  };

  /* ------------------------------------------------------------------- Card */
  // Fetched in full, not taken from the list: the grid rows carry no items and
  // no timeline, so a summary here would show an itemless order and then fail
  // to save.
  const cardTask = useTask(cardId);
  const onCardSave = (id: string, values: TaskFormValues, items: TaskItem[]) => actions.update(id, values, items);

  /* --------------------------------------------------------------- New task */
  const onCreate = async (values: TaskFormValues, items: TaskItem[]) => {
    // No tab jump any more: the one list already shows the new order, at the
    // top. On failure the card stays open with the operator's input intact.
    return actions.create(values, items);
  };

  // Same reason: the read-only view shows items and history.
  const viewTask = useTask(viewId);
  // The map needs the detail record too — the grid row carries no driver id.
  const trackTask = useTask(trackId);

  return (
    <div className="flex h-full flex-col">
      {/* Page head */}
      <div className="flex items-baseline gap-3 px-4 pt-4 pb-2">
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">Consignments</h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          <b className="font-semibold text-foreground">{rows.length}</b> shown
        </span>
      </div>

      {/* Page tabs + filters */}
      {/* Stacked on phones: tabs (scrolling sideways), then the filters. */}
      <div className="flex flex-col border-b sm:flex-row sm:items-end sm:justify-between sm:pr-4">
        <div className="min-w-0 flex-1 overflow-x-auto">
          <Tabs value={filters.tab} onChange={setTab} items={TAB_ITEMS} />
        </div>
        {filters.tab !== 'search' && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 sm:px-0 sm:pt-0 sm:pl-3">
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
          </div>
        )}
      </div>

      {filters.tab === 'search' ? (
        <SearchPanel onView={(id) => openView(id)} />
      ) : (
        <>
          <TaskToolbar
            selectedCount={selection.selected.length}
            totals={totals}
            tableQ={filters.tableQ}
            onTableQ={setTableQ}
            actions={toolbarActions}
            opsFilter={opsFilter}
            onOpsFilterChange={onOpsFilterChange}
          />
          <div className="min-h-0 flex-1 overflow-auto p-2 sm:p-4">
            <NewConsignmentCard
              open={showNewTask}
              onClose={() => setShowNewTask(false)}
              onCreate={onCreate}
              handoff={handoff}
            />
            <TaskTable
              rows={rows}
              visibleKeys={columns.visibleKeys}
              selected={selection.selected}
              onToggleRow={selection.toggle}
              onToggleAll={onToggleAll}
              handlers={handlers}
            />
          </div>
        </>
      )}

      {/* Modals & popovers */}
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
        open={!!statusId}
        task={statusTask}
        onClose={() => setStatusId(null)}
        onSave={doChangeStatus}
        unassign={statusUnassign}
      />
      <ConfirmDialog
        open={unassignConfirmOpen}
        title={`Unassign ${unassignCount} orders?`}
        body="Only orders still Assigned are changed — orders a driver has already started are skipped. Their drivers are told the job was removed."
        confirmLabel="Unassign"
        busy={unassignBusy}
        onConfirm={doUnassignMany}
        onCancel={() => {
          if (!unassignBusy) setUnassignConfirmOpen(false);
        }}
      />
      <TaskCardModal
        open={!!cardId}
        task={cardTask}
        onClose={() => setCardId(null)}
        onSave={onCardSave}
        onChangeStatus={(id) => {
          setCardId(null);
          setStatusId(id);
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
