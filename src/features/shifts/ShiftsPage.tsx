/**
 * Customer shifts: who wants to start, who is working now, and what was worked. In the
 * same shell as Consignments and Drivers: tabs with numbers, a toolbar and one table
 * (cards on a phone), with the chosen shift and a live map beside it.
 *
 * The open shifts come from the one answer the whole console shares (`live.ts`); only the
 * past ones are read here, page by page.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ReceiptTextIcon, TriangleAlertIcon } from 'lucide-react';
import { Button, Icon, Input, Modal, Popover, Select, SplitButton, Tabs } from '@/ui';
import { cn } from '@/lib/utils';
import { api, type ShiftDto } from '@/lib/api';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { isOpenShift } from '@/domain/shifts';
import { useAuth } from '@/state/AuthProvider';
import { useShiftCustomers, useShiftHistory } from './history';
import { shiftDetailKey, SHIFTS_POLL_MS, useShiftsLive } from './live';
import { searchShifts, sortRunning, sortWaiting, tabOf, type ShiftTab } from './tabs';
import { useShiftActions } from './useShiftActions';
import type { ShiftHandlers } from './components/ShiftActions';
import { ShiftFacts, ShiftHead } from './components/ShiftDetails';
import { MENU_ITEM } from './components/look';
import { shiftColumns } from './components/shiftColumns';
import { ShiftCardList, ShiftTable } from './components/ShiftTable';
import { ShiftWindows, type OpenWindow } from './components/ShiftWindows';
import { ShiftsMap } from './components/ShiftsMap';

/** Narrower than this there is no room beside the table: the details open in a window. */
const NO_ROOM_QUERY = '(max-width: 1279px)';

const NOTHING_YET: Record<ShiftTab, string> = {
  waiting: 'Nobody is waiting',
  running: 'No shift is running',
  ended: 'No ended shifts',
  closed: 'No closed shifts',
};

/** The numbers after the tab names, as round badges. */
const TAB_COUNTS = cn(
  '[&_[role=tab]>span]:ml-0 [&_[role=tab]>span]:grid [&_[role=tab]>span]:h-5 [&_[role=tab]>span]:min-w-[22px] [&_[role=tab]>span]:place-items-center',
  '[&_[role=tab]>span]:bg-background [&_[role=tab]>span]:font-sans [&_[role=tab]>span]:text-xs [&_[role=tab]>span]:font-semibold [&_[role=tab]>span]:text-body [&_[role=tab]>span]:tabular-nums',
  '[&_[role=tab][data-state=active]>span]:bg-primary-soft [&_[role=tab][data-state=active]>span]:text-primary',
);

const CHIP =
  'inline-flex h-[30px] cursor-pointer items-center gap-[7px] rounded-[6px] border px-2.5 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring/50';

/** The scrollbar stands in the margin: nothing moves when it comes or goes. */
const SCROLLBAR_OUTSIDE = '-mr-[15px] [scrollbar-gutter:stable]';

const NO_FILTER = { clientId: '', from: '', to: '', unbilled: false };

/** What was typed, once the typing stops for a moment. */
function useSettled(text: string): string {
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), 300);
    return () => clearTimeout(timer);
  }, [text]);
  return settled;
}

export function ShiftsPage() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const phone = useMediaQuery(PHONE_QUERY);
  const beside = !useMediaQuery(NO_ROOM_QUERY);
  const live = useShiftsLive();
  const customers = useShiftCustomers();
  const { run, busyId } = useShiftActions();
  const [params, setParams] = useSearchParams();
  const [openWindow, setOpenWindow] = useState<OpenWindow | null>(null);
  const [menu, setMenu] = useState(false);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState(NO_FILTER);
  const [problemsOnly, setProblemsOnly] = useState(false);

  const offset = live.data?.clockOffsetMs ?? 0;
  const shifts = useMemo(() => live.data?.shifts ?? [], [live.data]);
  const waiting = useMemo(() => sortWaiting(shifts.filter((s) => tabOf(s.status) === 'waiting')), [shifts]);
  const running = useMemo(() => sortRunning(shifts.filter((s) => s.status === 'RUNNING')), [shifts]);

  /* ------------------------------------------------------- the tab, and the chosen shift */

  // Null until the first answer says where somebody is needed. After that only a person
  // changes it, or a link to a shift.
  const [picked, setPicked] = useState<ShiftTab | null>(null);
  const tab = picked ?? 'running';
  const past = tab === 'ended' || tab === 'closed' ? tab : null;
  const unbilled = tab === 'ended' && filter.unbilled;
  const search = useSettled(q.trim());
  // While a year is typed, each digit of it makes another valid day.
  const from = useSettled(filter.from);
  const to = useSettled(filter.to);
  const history = useShiftHistory(past, {
    q: search,
    clientId: filter.clientId,
    from,
    to,
    billed: unbilled ? 'no' : undefined,
  });
  const pastShifts = useMemo(() => history.data?.pages.flatMap((p) => p.data) ?? [], [history.data]);

  const selectedId = params.get('shift');
  const detail = useQuery({
    queryKey: shiftDetailKey(selectedId ?? ''),
    queryFn: () => api.getShift(selectedId!),
    enabled: selectedId !== null,
    // Not kept: what was read when it was last open may be older than its row in the list.
    gcTime: 0,
    // The same net under it as under the live list, so that the two cannot disagree for long.
    refetchInterval: ({ state }) => state.data && isOpenShift(state.data.status) && SHIFTS_POLL_MS,
  });
  const byId = (s: ShiftDto) => s.id === selectedId;
  const selected = detail.data ?? shifts.find(byId) ?? pastShifts.find(byId) ?? null;

  // A shift that is chosen here or by a link opens its tab, once. What happens to it
  // afterwards does not take the table away from under the mouse.
  const [shownFor, setShownFor] = useState<string | null>(null);
  if (selectedId !== shownFor && (selected || selectedId === null)) {
    setShownFor(selectedId);
    if (selected) setPicked(tabOf(selected.status));
  }
  if (picked === null && live.data && (selectedId === null || detail.isError)) {
    setPicked(shifts.some((s) => s.status === 'WAITING') ? 'waiting' : 'running');
  }

  const select = (id: string | null) => setParams(id ? { shift: id } : {}, { replace: true });
  const openTab = (next: string) => {
    setPicked(next as ShiftTab);
    setProblemsOnly(false);
    select(null);
  };

  /* -------------------------------------------------------------------------- the rows */

  // Problems with shifts that are over. They may be many pages back, so they have a button.
  const problemsIn = (t: ShiftTab) =>
    shifts.filter((s) => s.issue && !isOpenShift(s.status) && tabOf(s.status) === t);
  const problems = past ? problemsIn(past) : [];
  if (problemsOnly && problems.length === 0) setProblemsOnly(false);

  const ofTab = past ? (problemsOnly ? problems : pastShifts) : tab === 'waiting' ? waiting : running;
  const rows = past && !problemsOnly ? ofTab : searchShifts(ofTab, q);
  const more = past !== null && !problemsOnly && history.hasNextPage;

  const source = past && !problemsOnly ? history : live;
  const failed = source.isError && !source.data;
  const noCustomers = customers.data?.length === 0;
  const filtered =
    q.trim() !== '' ||
    (past !== null && Boolean(filter.clientId || filter.from || filter.to || unbilled));
  const emptyText = source.isPending
    ? 'Loading…'
    : filtered
      ? 'No shifts found'
      : NOTHING_YET[tab];

  // A new list starts at its top, and so does another shift beside it.
  const scroller = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [tab, problemsOnly, search, filter]);
  useEffect(() => {
    if (pane.current) pane.current.scrollTop = 0;
  }, [selectedId]);

  /* ----------------------------------------------------------------------- the actions */

  const on: ShiftHandlers = {
    busyId,
    approve: (s) => void run(s.id, () => api.approveShift(s.id), 'Approved'),
    remind: (s) => void run(s.id, () => api.remindShift(s.id), `Reminded ${s.driver.name}`),
    open: (kind, shift) => setOpenWindow({ kind, shift }),
  };
  const columns = shiftColumns(tab, offset, on);

  const newShift = (kind: 'ask' | 'add') => () => {
    setMenu(false);
    setOpenWindow({ kind });
  };
  const newButton = (
    <Popover
      open={menu}
      onClose={() => setMenu(false)}
      align="right"
      width={180}
      trigger={
        <SplitButton
          leadingPlus
          disabled={noCustomers}
          onMain={newShift('ask')}
          onToggle={() => setMenu((m) => !m)}
        >
          Ask a driver
        </SplitButton>
      }
    >
      <div className="py-1">
        <button type="button" className={MENU_ITEM} onClick={newShift('ask')}>
          <Icon name="userPlus" size={16} />
          Ask a driver
        </button>
        <button type="button" className={MENU_ITEM} onClick={newShift('add')}>
          <Icon name="pencil" size={16} />
          Add by hand
        </button>
      </div>
    </Popover>
  );

  const warnIn = (t: ShiftTab) =>
    problemsIn(t).length > 0 && (
      <TriangleAlertIcon aria-label="Something to check" className="size-4 text-warning" />
    );
  const tabs = (
    <Tabs
      underline={!phone}
      value={picked ?? ''}
      onChange={openTab}
      items={[
        { value: 'waiting', label: 'Waiting', count: waiting.length },
        { value: 'running', label: 'Running', count: running.length },
        { value: 'ended', label: 'Ended', icon: warnIn('ended') },
        { value: 'closed', label: 'Closed', icon: warnIn('closed') },
      ]}
    />
  );

  const toBill = live.data?.toBill ?? 0;
  const field = 'h-8 rounded-[6px]';
  const dayField = cn(field, phone ? 'min-w-0 flex-1' : 'w-[138px]');
  const toolbar = (
    <div
      className={cn(
        'flex min-h-12 flex-wrap items-center gap-x-3',
        phone ? 'gap-y-2 border-b px-3 py-2' : 'gap-y-1',
      )}
    >
      {problems.length > 0 && (
        <button
          type="button"
          aria-pressed={problemsOnly}
          onClick={() => setProblemsOnly((p) => !p)}
          className={cn(
            CHIP,
            problemsOnly
              ? 'border-transparent bg-[color-mix(in_srgb,var(--status-warning)_var(--pill-mix),var(--pill-base))] text-[color-mix(in_srgb,var(--status-warning)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--status-warning)_var(--pill-line),transparent)]'
              : 'border-[color-mix(in_srgb,var(--status-warning)_40%,var(--bg-panel))] bg-[color-mix(in_srgb,var(--status-warning)_8%,var(--bg-panel))] text-[color-mix(in_srgb,var(--status-warning)_70%,var(--color-foreground))]',
          )}
        >
          <TriangleAlertIcon className="size-4" />
          To check {problems.length}
        </button>
      )}
      {past && !problemsOnly && (
        <>
          {tab === 'ended' && (
            <button
              type="button"
              aria-pressed={filter.unbilled}
              onClick={() => setFilter((f) => ({ ...f, unbilled: !f.unbilled }))}
              className={cn(
                CHIP,
                filter.unbilled
                  ? 'border-primary bg-primary-soft text-primary'
                  : 'border-control bg-card text-body hover:bg-soft',
              )}
            >
              <ReceiptTextIcon className="size-4" />
              Not billed {toBill}
            </button>
          )}
          <Select
            aria-label="Customer"
            className={cn(field, 'shadow-none')}
            style={{ width: 170 }}
            value={filter.clientId}
            placeholder="All customers"
            options={(customers.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
            onChange={(e) => setFilter((f) => ({ ...f, clientId: e.target.value }))}
          />
          <span className={cn('flex items-center gap-1.5 text-sm text-body', phone && 'w-full')}>
            From
            <Input
              type="date"
              aria-label="From day"
              className={dayField}
              max={filter.to || undefined}
              value={filter.from}
              onChange={(e) => setFilter((f) => ({ ...f, from: e.target.value }))}
            />
            to
            <Input
              type="date"
              aria-label="To day"
              className={dayField}
              min={filter.from || undefined}
              value={filter.to}
              onChange={(e) => setFilter((f) => ({ ...f, to: e.target.value }))}
            />
          </span>
        </>
      )}
      {source.isError && source.data && (
        <span role="status" className="text-xs text-destructive">
          Could not refresh
        </span>
      )}
      <div className={cn('ml-auto flex items-center gap-4', phone && 'w-full')}>
        <span className="text-sm whitespace-nowrap text-body tabular-nums">
          <b className="font-semibold text-foreground">
            {rows.length}
            {more && '+'}
          </b>{' '}
          {rows.length === 1 ? 'shift' : 'shifts'}
        </span>
        <div className={phone ? 'min-w-0 flex-1' : 'w-[220px]'}>
          <Input
            icon={<Icon name="search" size={16} />}
            placeholder="Driver or customer"
            aria-label="Search shifts"
            className={field}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </div>
      </div>
    </div>
  );

  const List = phone ? ShiftCardList : ShiftTable;
  const list = (
    <div
      ref={scroller}
      className={cn(
        'min-h-0 min-w-0 flex-1 overflow-auto',
        phone ? 'p-2' : cn('pb-2', SCROLLBAR_OUTSIDE),
      )}
    >
      {failed ? (
        <p role="alert" className="py-10 text-center text-sm text-danger">
          {source.error?.message}
        </p>
      ) : noCustomers && rows.length === 0 && !filtered && !source.isPending ? (
        <div className="flex flex-col items-center gap-1 px-4 py-16 text-center">
          <Icon name="clock" size={28} className="mb-2 text-muted-foreground" />
          <p className="font-semibold text-foreground">No customer is billed by the hour yet</p>
          <p className="text-sm text-muted-foreground">
            An admin can switch it on under Finance, Clients.
          </p>
          {user.role === 'admin' && (
            <Button size="sm" className="mt-3" onClick={() => navigate('/finance/clients')}>
              Open Clients
            </Button>
          )}
        </div>
      ) : (
        <>
          <List
            columns={columns}
            rows={rows}
            emptyText={emptyText}
            selectedId={selectedId}
            onSelect={(s) => select(s.id)}
          />
          {more && (
            <div className="flex justify-center py-3">
              <Button
                size="sm"
                disabled={history.isFetchingNextPage}
                onClick={() => void history.fetchNextPage()}
              >
                {history.isFetchingNextPage ? 'Loading…' : 'Load more'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );

  const details = (
    <>
      {selected && (
        <ShiftHead
          shift={selected}
          offset={offset}
          on={on}
          onClose={beside ? () => select(null) : undefined}
        />
      )}
      {selectedId && !selected ? (
        <p
          role={detail.isError ? 'alert' : undefined}
          className={cn('py-10 text-center text-sm', detail.isError ? 'text-danger' : 'text-muted-foreground')}
        >
          {detail.error?.message ?? 'Loading…'}
        </p>
      ) : (
        <ShiftsMap running={running} selected={selected} offset={offset} onSelect={select} />
      )}
      {selected && <ShiftFacts shift={selected} on={on} />}
    </>
  );

  return (
    <div className={cn('flex h-full flex-col', !phone && 'p-2 max-[1439px]:p-1')}>
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          TAB_COUNTS,
          !phone && 'rounded-md bg-card px-6 max-[1439px]:px-4',
        )}
      >
        {phone ? (
          <>
            <h1 className="px-4 pt-4 pb-2 font-display text-[22px] font-bold tracking-tight text-foreground">
              Customer shifts
            </h1>
            <div className="flex flex-col border-b sm:flex-row sm:items-end sm:justify-between sm:pr-4">
              <div className="min-w-0 flex-1 overflow-x-auto">{tabs}</div>
              <div className="px-3 py-2 sm:px-0 sm:pt-0 sm:pl-3">{newButton}</div>
            </div>
          </>
        ) : (
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 border-b">
            <h1 className="sr-only">Customer shifts</h1>
            {tabs}
            <div className="ix-tab-actions flex items-center py-2">{newButton}</div>
          </div>
        )}
        {toolbar}
        <div className="flex min-h-0 flex-1 gap-5 max-[1439px]:gap-4">
          {list}
          {beside && (
            <aside
              ref={pane}
              aria-label={selected ? 'Shift details' : 'Drivers on a shift now'}
              className={cn(
                'flex w-[435px] shrink-0 flex-col overflow-y-auto border-l pt-1 pb-4 pl-5 max-[1439px]:w-[355px] max-[1439px]:pl-4',
                SCROLLBAR_OUTSIDE,
              )}
            >
              {details}
            </aside>
          )}
        </div>
      </div>

      {!beside && selectedId && (
        <Modal
          open
          width={520}
          title={selected ? `${selected.client.name} shift` : 'Shift'}
          onClose={() => select(null)}
        >
          <div className="flex flex-col">{details}</div>
        </Modal>
      )}

      {openWindow && (
        <ShiftWindows open={openWindow} offset={offset} onClose={() => setOpenWindow(null)} />
      )}
    </div>
  );
}
