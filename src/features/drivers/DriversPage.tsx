/**
 * Drivers — the courier roster, in the same shell as Consignments: tabs with numbers,
 * a toolbar and one table (cards on a phone).
 *
 * Everything about a driver lives here: identity, their phone-app login (the email and
 * password dispatch types when adding them), shift state, live load, photo and ID card.
 * Drivers leave by being deactivated, never deleted, so their deliveries still say who
 * made them. Operators and admins can do the same things here.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileSpreadsheetIcon, PowerIcon, TriangleAlertIcon } from 'lucide-react';
import {
  Avatar,
  Button,
  DataTable,
  Icon,
  Input,
  Popover,
  SplitButton,
  Tabs,
  type ColumnDef,
} from '@/ui';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import type { ShiftDto } from '@/lib/api';
import { DriverShiftTag } from '@/components/DriverShiftTag';
import { useOpenShiftOf } from '@/features/shifts/live';
import { useDriversStore } from '@/store/DriversProvider';
import {
  DRIVER_TABS,
  driverTabCounts,
  inDriverTab,
  searchDrivers,
  shiftLabel,
  sortDrivers,
  type Driver,
  type DriverTab,
} from '@/domain/driver';
import { TablePager } from '@/features/tasks/components/TablePager';
import { DriverFormDialog } from './components/DriverFormDialog';
import { SetPasswordDialog } from './components/SetPasswordDialog';
import { useDriverActions } from './hooks/useDriverActions';
import { DriverImportDialog } from './import/DriverImportDialog';

/** Smaller laptops: the App login column gives way, so the names are not cut. */
const NARROW_QUERY = '(max-width: 1439px)';

/** Rows per page, as on Consignments. */
const TABLE_PAGE = 100;

const MENU_ITEM =
  'flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent';

/** The numbers after the tab names, as round badges. */
const TAB_COUNTS = cn(
  '[&_[role=tab]>span]:ml-0 [&_[role=tab]>span]:grid [&_[role=tab]>span]:h-5 [&_[role=tab]>span]:min-w-[22px] [&_[role=tab]>span]:place-items-center',
  '[&_[role=tab]>span]:bg-background [&_[role=tab]>span]:font-sans [&_[role=tab]>span]:text-xs [&_[role=tab]>span]:font-semibold [&_[role=tab]>span]:text-body [&_[role=tab]>span]:tabular-nums',
  '[&_[role=tab][data-state=active]>span]:bg-primary-soft [&_[role=tab][data-state=active]>span]:text-primary',
);

/**
 * The shared table with the look of the orders table. Its header stays while the rows scroll
 * under it, so the table's own scrolling box is switched off: the box around it scrolls.
 */
const TABLE_LOOK = cn(
  '[&_[data-slot=table-container]]:overflow-visible',
  '[&_table]:min-w-[1240px] [&_table]:table-fixed [&_table]:border-separate [&_table]:border-spacing-0',
  '[&_thead]:sticky [&_thead]:top-0 [&_thead]:z-[2]',
  '[&_th]:h-9 [&_th]:bg-table-head [&_th]:px-1.5 [&_th]:font-semibold [&_th:first-child]:pl-4',
);

const rowLook = (d: Driver) =>
  cn(
    'hover:bg-soft [&>td]:h-12 [&>td]:overflow-hidden [&>td]:border-b [&>td]:border-row-line [&>td]:px-1.5 [&>td]:py-0',
    '[&>td:first-child]:pl-4 [&>td:first-child]:shadow-[inset_4px_0_0_var(--row-status)]',
    '[&>td:last-child]:overflow-visible [&>td:last-child]:pr-0',
    d.active && d.onShift
      ? '[--row-status:var(--status-success)]'
      : '[--row-status:var(--color-border-control)]',
    !d.active && 'text-muted-foreground',
  );

/* Cell renderers shared by the table (desktop) and the cards (phones). */

const NONE = <span className="text-muted-foreground">–</span>;

const TAG =
  'inline-flex h-[22px] shrink-0 items-center gap-1 rounded-[4px] px-2 text-xs font-semibold';

function DriverIdentity({
  driver: d,
  shift,
  className,
}: {
  driver: Driver;
  /** The customer shift they have open. */
  shift?: ShiftDto;
  className?: string;
}) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <Avatar name={d.name} src={d.photoUrl} size={30} />
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0 items-center gap-x-2.5 gap-y-1 max-md:flex-wrap">
          <span className="truncate font-medium" title={d.name}>
            {d.name}
          </span>
          {d.inHouse && (
            <span className={cn(TAG, 'bg-primary-soft text-primary')}>
              <Icon name="truck" size={13} />
              In-house
            </span>
          )}
        </span>
        {/* Under the name: beside it there is no room for both. */}
        {shift && <DriverShiftTag shift={shift} />}
      </span>
    </span>
  );
}

function LoginText({ driver: d, narrow = false }: { driver: Driver; narrow?: boolean }) {
  if (!d.loginEmail) return <span className="text-muted-foreground">No login</span>;
  return (
    <span className="flex min-w-0 items-center gap-x-2 gap-y-1 max-md:flex-wrap">
      <span className="truncate" title={d.loginEmail}>
        {d.loginEmail}
      </span>
      {d.defaultPassword && (
        <span
          title="Default password: still uses test1234"
          className={cn(
            TAG,
            'bg-[color-mix(in_srgb,var(--status-warning)_12%,var(--bg-panel))] text-[color-mix(in_srgb,var(--status-warning)_72%,var(--color-foreground))]',
          )}
        >
          <TriangleAlertIcon className="size-[13px]" />
          {narrow ? 'Default' : 'Default password'}
        </span>
      )}
    </span>
  );
}

function ShiftBadge({ driver: d }: { driver: Driver }) {
  return (
    <span
      className={cn(
        'inline-grid h-[22px] w-[84px] shrink-0 place-items-center rounded-[4px] align-middle text-xs font-medium',
        d.active && d.onShift
          ? 'bg-[color-mix(in_srgb,var(--status-success)_var(--pill-mix),var(--pill-base))] text-[color-mix(in_srgb,var(--status-success)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--status-success)_var(--pill-line),transparent)]'
          : 'bg-background text-body',
      )}
    >
      {shiftLabel(d)}
    </span>
  );
}

function LoadText({ driver: d }: { driver: Driver }) {
  return (
    <span className={cn('tabular-nums', d.activeLoad === 0 && 'text-muted-foreground')}>
      {d.activeLoad}
    </span>
  );
}

function CardDetail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-20 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/**
 * One driver as a card. Phones get these instead of the table, because a table this wide
 * pushes the details and every row action off-screen to the right.
 */
function DriverCard({
  driver: d,
  shift,
  actions,
}: {
  driver: Driver;
  shift?: ShiftDto;
  actions: ReactNode;
}) {
  return (
    <li
      className={cn(
        'rounded-lg border bg-card p-3 text-[12.5px] shadow-xs',
        !d.active && 'text-muted-foreground',
      )}
    >
      <div className="flex items-start gap-2">
        <DriverIdentity driver={d} shift={shift} className="min-w-0 flex-1 text-sm" />
        <ShiftBadge driver={d} />
      </div>
      <div className="mt-2 flex flex-col gap-1">
        <CardDetail label="External ID">{d.code || NONE}</CardDetail>
        <CardDetail label="Phone">{d.mobile || NONE}</CardDetail>
        <CardDetail label="App login">
          <LoginText driver={d} />
        </CardDetail>
        <CardDetail label="Open orders">
          <LoadText driver={d} />
        </CardDetail>
      </div>
      <div className="mt-2 flex justify-end border-t pt-2">{actions}</div>
    </li>
  );
}

export function DriversPage() {
  const store = useDriversStore();
  const actions = useDriverActions();
  const shiftOf = useOpenShiftOf();
  // True below 768px; false in jsdom, so tests keep exercising the table.
  const phone = useMediaQuery(PHONE_QUERY);
  const narrow = useMediaQuery(NARROW_QUERY);

  const [tab, setTab] = useState<DriverTab>('all');
  const [defaultOnly, setDefaultOnly] = useState(false);
  const [q, setQ] = useState('');
  // Which menu is open: the one beside New driver ('new') or a driver's, by id.
  const [menu, setMenu] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [dialog, setDialog] = useState<{ driver: Driver | null } | null>(null);
  // The window follows the roster if this driver's login changes meanwhile. If the
  // driver is gone it keeps the row it opened with, so the server's reason stays
  // readable.
  const [passwordFor, setPasswordFor] = useState<{ driver: Driver } | null>(null);
  const passwordDriver =
    store.drivers.find((d) => d.id === passwordFor?.driver.id) ?? passwordFor?.driver ?? null;

  const counts = useMemo(() => driverTabCounts(store.drivers), [store.drivers]);
  const defaults = store.drivers.filter((d) => d.active && d.defaultPassword).length;
  // Nobody has it any more: the filter goes together with its button.
  if (defaultOnly && defaults === 0) setDefaultOnly(false);

  const rows = useMemo(() => {
    const shown = store.drivers.filter(
      (d) => inDriverTab(d, tab) && (!defaultOnly || d.defaultPassword),
    );
    return sortDrivers(searchDrivers(shown, q));
  }, [store.drivers, tab, defaultOnly, q]);

  const [page, setPage] = useState(1);
  const tableRef = useRef<HTMLDivElement>(null);
  useEffect(() => setPage(1), [tab, defaultOnly, q]);
  const pageCount = Math.max(1, Math.ceil(rows.length / TABLE_PAGE));
  const shownPage = Math.min(page, pageCount);
  const pageRows = rows.slice((shownPage - 1) * TABLE_PAGE, shownPage * TABLE_PAGE);
  const onPage = (next: number) => {
    setPage(next);
    if (tableRef.current) tableRef.current.scrollTop = 0;
  };

  const openNew = () => {
    setMenu(null);
    setDialog({ driver: null });
  };

  const addDrivers = (
    <Popover
      open={menu === 'new'}
      onClose={() => setMenu(null)}
      align="right"
      width={200}
      trigger={
        <SplitButton
          onMain={openNew}
          onToggle={() => setMenu((m) => (m === 'new' ? null : 'new'))}
          leadingPlus
        >
          New driver
        </SplitButton>
      }
    >
      <div className="py-1">
        <button type="button" className={MENU_ITEM} onClick={openNew}>
          <Icon name="plus" size={16} />
          New driver
        </button>
        <button
          type="button"
          className={MENU_ITEM}
          onClick={() => {
            setMenu(null);
            setImporting(true);
          }}
        >
          <FileSpreadsheetIcon className="size-4" />
          Import from Excel
        </button>
      </div>
    </Popover>
  );

  // The row actions, shared by the table's last column and each phone card's footer.
  const renderActions = (d: Driver) => {
    const look = 'rounded-[6px] border-control bg-card';
    return (
      <span className="inline-flex gap-1.5 align-middle">
        <Button size="sm" className={look} onClick={() => setDialog({ driver: d })}>
          Edit
        </Button>
        <Button size="sm" className={look} onClick={() => setPasswordFor({ driver: d })}>
          Set password
        </Button>
        <Popover
          open={menu === d.id}
          onClose={() => setMenu(null)}
          align="right"
          width={160}
          trigger={
            <Button
              size="sm"
              className={cn(look, 'w-7 px-0 pointer-coarse:w-9')}
              aria-label={`More for ${d.name}`}
              aria-expanded={menu === d.id}
              onClick={() => setMenu((m) => (m === d.id ? null : d.id))}
            >
              <Icon name="chevronDown" size={16} />
            </Button>
          }
        >
          <div className="py-1">
            <button
              type="button"
              className={MENU_ITEM}
              onClick={() => {
                setMenu(null);
                void actions.setActive(d, !d.active);
              }}
            >
              <PowerIcon className="size-4" />
              {d.active ? 'Deactivate' : 'Reactivate'}
            </button>
          </div>
        </Popover>
      </span>
    );
  };

  // The driver's column takes the width the others leave.
  const columns: ColumnDef<Driver>[] = [
    {
      key: 'name',
      header: 'Driver',
      render: (d) => <DriverIdentity driver={d} shift={shiftOf.get(d.id)} />,
    },
    {
      key: 'code',
      header: 'External ID',
      width: 120,
      render: (d) =>
        d.code ? (
          <span className="block truncate" title={d.code}>
            {d.code}
          </span>
        ) : (
          NONE
        ),
    },
    {
      key: 'mobile',
      header: 'Phone',
      width: 150,
      render: (d) => (d.mobile ? <span className="tabular-nums">{d.mobile}</span> : NONE),
    },
    {
      key: 'login',
      header: 'App login',
      width: narrow ? 270 : 330,
      render: (d) => <LoginText driver={d} narrow={narrow} />,
    },
    {
      key: 'shift',
      header: 'Shift',
      width: 104,
      align: 'center',
      render: (d) => <ShiftBadge driver={d} />,
    },
    {
      key: 'load',
      header: 'Open orders',
      width: 104,
      align: 'center',
      render: (d) => <LoadText driver={d} />,
    },
    { key: 'actions', header: '', width: 210, align: 'right', render: renderActions },
  ];

  const tabs = (
    <Tabs
      underline={!phone}
      value={tab}
      onChange={(next) => setTab(next as DriverTab)}
      items={DRIVER_TABS.map((t) => ({ ...t, count: counts[t.value] }))}
    />
  );

  const failed = store.error !== null && store.drivers.length === 0;
  const emptyText = store.loading
    ? 'Loading…'
    : store.drivers.length === 0
      ? 'No drivers yet'
      : 'No drivers found';

  return (
    <div className={cn('flex h-full flex-col', !phone && 'p-2 max-[1439px]:p-1')}>
      {/* On a computer, one white panel holds the tabs, the toolbar and the table. */}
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
              Drivers
            </h1>
            <div className="flex flex-col border-b sm:flex-row sm:items-end sm:justify-between sm:pr-4">
              <div className="min-w-0 flex-1 overflow-x-auto">{tabs}</div>
              <div className="px-3 py-2 sm:px-0 sm:pt-0 sm:pl-3">{addDrivers}</div>
            </div>
          </>
        ) : (
          <div className="flex min-h-14 flex-wrap items-center justify-between gap-x-6 border-b">
            <h1 className="sr-only">Drivers</h1>
            {tabs}
            <div className="ix-tab-actions flex items-center py-2">{addDrivers}</div>
          </div>
        )}

        <div
          className={cn(
            'flex min-h-12 flex-wrap items-center gap-x-4',
            phone ? 'gap-y-2 border-b px-3 py-2' : 'gap-y-1',
          )}
        >
          {defaults > 0 && (
            <button
              type="button"
              aria-pressed={defaultOnly}
              onClick={() => setDefaultOnly((on) => !on)}
              className={cn(
                'inline-flex h-[30px] cursor-pointer items-center gap-[7px] rounded-[6px] border px-2.5 text-[13px] font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                defaultOnly
                  ? 'border-transparent bg-[color-mix(in_srgb,var(--status-warning)_var(--pill-mix),var(--pill-base))] text-[color-mix(in_srgb,var(--status-warning)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--status-warning)_var(--pill-line),transparent)]'
                  : 'border-[color-mix(in_srgb,var(--status-warning)_40%,var(--bg-panel))] bg-[color-mix(in_srgb,var(--status-warning)_8%,var(--bg-panel))] text-[color-mix(in_srgb,var(--status-warning)_70%,var(--color-foreground))]',
              )}
            >
              <TriangleAlertIcon className="size-4" />
              Default password {defaults}
            </button>
          )}
          {store.error && !failed && (
            <span role="status" className="text-xs text-destructive">
              Could not refresh
            </span>
          )}
          <div className={cn('ml-auto flex items-center gap-4', phone && 'w-full')}>
            <span className="text-sm whitespace-nowrap text-body tabular-nums">
              <b className="font-semibold text-foreground">{rows.length}</b>{' '}
              {rows.length === 1 ? 'driver' : 'drivers'}
            </span>
            <div className={phone ? 'min-w-0 flex-1' : 'w-[260px]'}>
              <Input
                icon={<Icon name="search" size={16} />}
                placeholder="Name, ID, phone or email"
                aria-label="Search drivers"
                className="h-8 rounded-[6px]"
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          </div>
        </div>

        <div
          ref={tableRef}
          className={cn(
            'min-h-0 flex-1 overflow-auto',
            // The scrollbar stands in the panel's margin, so the table keeps the toolbar's right edge.
            phone ? 'p-2 sm:p-4' : cn('-mr-[15px] pb-2 [scrollbar-gutter:stable]', TABLE_LOOK),
          )}
        >
          {failed ? (
            <p role="alert" className="py-10 text-center text-sm text-danger">
              {store.error?.message}
            </p>
          ) : !phone ? (
            <DataTable
              columns={columns}
              rows={pageRows}
              rowKey={(d) => d.id}
              rowClassName={rowLook}
              emptyText={emptyText}
            />
          ) : rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{emptyText}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {pageRows.map((d) => (
                <DriverCard
                  key={d.id}
                  driver={d}
                  shift={shiftOf.get(d.id)}
                  actions={renderActions(d)}
                />
              ))}
            </ul>
          )}
          <TablePager
            page={shownPage}
            pageCount={pageCount}
            count={rows.length}
            pageSize={TABLE_PAGE}
            onPage={onPage}
          />
        </div>
      </div>

      {importing && <DriverImportDialog onClose={() => setImporting(false)} />}

      {/* These two close themselves after a save. One closed while still saving must
          not take down a window opened since, so each closes only its own. */}
      {dialog && (
        <DriverFormDialog
          open
          driver={dialog.driver}
          onClose={() => setDialog((now) => (now === dialog ? null : now))}
        />
      )}

      {passwordDriver && (
        <SetPasswordDialog
          driver={passwordDriver}
          onClose={() => setPasswordFor((now) => (now === passwordFor ? null : now))}
        />
      )}
    </div>
  );
}
