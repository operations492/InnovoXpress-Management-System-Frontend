/**
 * Drivers — the courier roster.
 *
 * Everything about a driver lives here: identity, their phone-app login (the
 * email and password dispatch types when adding them), shift state, live load,
 * photo and ID card. Drivers leave by being deactivated, so their deliveries
 * still say who made them.
 *
 * Operators add drivers and set app passwords; every other change is admin-only.
 */
import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { Avatar, Button, ConfirmDialog, DataTable, Icon, Input, type ColumnDef } from '@/ui';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useAuth } from '@/state/AuthProvider';
import { useDriversStore } from '@/store/DriversProvider';
import { canDelete, shiftLabel, type Driver } from '@/domain/driver';
import { DriverFormDialog } from './components/DriverFormDialog';
import { DriverDocumentsDialog } from './components/DriverDocumentsDialog';
import { SetPasswordDialog } from './components/SetPasswordDialog';
import { useDriverActions } from './hooks/useDriverActions';

/* Cell renderers shared by the table (desktop) and the cards (phones). */

function DriverIdentity({ driver: d, className }: { driver: Driver; className?: string }) {
  return (
    <span className={cn('flex items-center gap-2.5', className)}>
      <Avatar name={d.name} src={d.photoUrl} size={30} />
      <span className="min-w-0">
        <span
          className={cn(
            'block truncate text-sm',
            d.active ? 'font-medium text-foreground' : 'text-muted-foreground line-through',
          )}
        >
          {d.name}
        </span>
        {d.code && (
          <span className="block font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
            {d.code}
          </span>
        )}
      </span>
    </span>
  );
}

function LoginText({ driver: d }: { driver: Driver }) {
  return d.loginEmail ? (
    <span className="font-mono text-[12px] text-body">{d.loginEmail}</span>
  ) : (
    <span className="text-muted-foreground">No login</span>
  );
}

function ShiftText({ driver: d, className }: { driver: Driver; className?: string }) {
  return (
    <span
      className={cn(
        'font-mono text-[10px] uppercase tracking-wide',
        d.onShift && d.active ? 'text-primary' : 'text-muted-foreground',
        className,
      )}
    >
      {shiftLabel(d)}
    </span>
  );
}

function LoadText({ driver: d }: { driver: Driver }) {
  return <span className="font-mono text-[13px] tabular-nums">{d.activeLoad}</span>;
}

function CardDetail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <span className="w-16 shrink-0 text-[11px] text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate">{children}</span>
    </div>
  );
}

/**
 * One driver as a card. Phones get these instead of the table, because a
 * six-column table at phone width pushes the details and every row action
 * (Documents / Edit / Deactivate / Remove) off-screen to the right.
 */
function DriverCard({ driver: d, actions }: { driver: Driver; actions: ReactNode }) {
  return (
    <li className="rounded-lg border bg-card p-3 text-[12.5px] shadow-xs">
      <div className="flex items-start gap-2">
        <DriverIdentity driver={d} className="min-w-0 flex-1" />
        <ShiftText driver={d} className="shrink-0 pt-1" />
      </div>
      <div className="mt-2 flex flex-col gap-1">
        <CardDetail label="Mobile">{d.mobile ?? '—'}</CardDetail>
        <CardDetail label="App login">
          <LoginText driver={d} />
        </CardDetail>
        <CardDetail label="Load">
          <LoadText driver={d} />
        </CardDetail>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1 border-t pt-2">
        {actions}
      </div>
    </li>
  );
}

export function DriversPage() {
  const { user } = useAuth();
  const store = useDriversStore();
  const actions = useDriverActions();
  // True below 768px; false in jsdom, so tests keep exercising the table.
  const phone = useMediaQuery(PHONE_QUERY);

  const isAdmin = user?.role === 'admin';

  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; driver: Driver | null } | null>(
    null,
  );
  const [docsFor, setDocsFor] = useState<Driver | null>(null);
  // The window follows the roster if this driver's login changes meanwhile. If the
  // driver is gone it keeps the row it opened with, so the server's reason stays
  // readable.
  const [passwordFor, setPasswordFor] = useState<{ driver: Driver } | null>(null);
  const passwordDriver =
    store.drivers.find((d) => d.id === passwordFor?.driver.id) ?? passwordFor?.driver ?? null;
  const [confirm, setConfirm] = useState<Driver | null>(null);
  const [deleting, setDeleting] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return store.drivers.filter((d) => {
      if (!showInactive && !d.active) return false;
      if (!needle) return true;
      return (
        d.name.toLowerCase().includes(needle) ||
        (d.code ?? '').toLowerCase().includes(needle) ||
        (d.mobile ?? '').toLowerCase().includes(needle)
      );
    });
  }, [store.drivers, q, showInactive]);

  // The row actions, shared by the table's last column and each phone card's footer.
  const renderActions = useCallback(
    (d: Driver) => (
      <>
        {/* Admins manage documents inside Edit; everyone else can still view them. */}
        {!isAdmin && (
          <Button variant="ghost" size="sm" onClick={() => setDocsFor(d)}>
            Documents
          </Button>
        )}
        {isAdmin && (
          <Button variant="ghost" size="sm" onClick={() => setDialog({ mode: 'edit', driver: d })}>
            Edit
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => setPasswordFor({ driver: d })}>
          Set password
        </Button>
        {isAdmin && (
          <>
            <Button variant="ghost" size="sm" onClick={() => void actions.setActive(d, !d.active)}>
              {d.active ? 'Deactivate' : 'Reactivate'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Remove ${d.name}`}
              disabled={!canDelete(d)}
              title={canDelete(d) ? undefined : 'Has active work — deactivate instead'}
              onClick={() => setConfirm(d)}
            >
              <Icon name="trash" size={14} />
            </Button>
          </>
        )}
      </>
    ),
    [actions, isAdmin],
  );

  const columns = useMemo<ColumnDef<Driver>[]>(
    () => [
      { key: 'name', header: 'Driver', render: (d) => <DriverIdentity driver={d} /> },
      { key: 'mobile', header: 'Mobile', render: (d) => d.mobile ?? '—' },
      { key: 'login', header: 'App login', render: (d) => <LoginText driver={d} /> },
      { key: 'shift', header: 'Shift', render: (d) => <ShiftText driver={d} /> },
      { key: 'load', header: 'Load', align: 'right', render: (d) => <LoadText driver={d} /> },
      {
        key: 'actions',
        header: '',
        render: (d) => (
          <span className="flex items-center justify-end gap-1 max-sm:[&>button]:min-h-9 max-sm:[&>button]:min-w-9">
            {renderActions(d)}
          </span>
        ),
      },
    ],
    [renderActions],
  );

  const emptyText = store.drivers.length === 0 ? 'No drivers yet.' : 'Nothing matches.';

  return (
    <div className="flex flex-col gap-3 p-3 sm:gap-4 sm:p-4">
      <div>
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">
          Drivers
        </h1>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          The courier roster. Adding a driver creates their app login too, with the email and
          password you type.
        </p>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-3 py-3 sm:px-4 max-sm:[&>button]:min-h-9">
          <span className="min-w-0 font-mono text-[11px] text-muted-foreground">
            <b className="font-semibold text-foreground">{rows.length}</b> of {store.drivers.length}{' '}
            · {store.drivers.filter((d) => d.onShift && d.active).length} on shift
          </span>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<Icon name="plus" size={14} />}
            onClick={() => setDialog({ mode: 'create', driver: null })}
          >
            New driver
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border p-2 max-sm:[&>button]:min-h-9">
          {/* Full row on phones; the wrapper caps it at the old 280px from sm up. */}
          <div className="w-full sm:w-[280px]">
            <Input
              placeholder="Search name, code or mobile"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              icon={<Icon name="search" size={14} />}
            />
          </div>
          <Button
            variant={showInactive ? 'utility' : 'ghost'}
            size="sm"
            aria-pressed={showInactive}
            onClick={() => setShowInactive((v) => !v)}
          >
            Show inactive
          </Button>
        </div>

        {store.error ? (
          <p role="alert" className="p-4 text-center text-[13px] text-danger sm:p-6">
            {store.error.message}
          </p>
        ) : store.loading ? (
          <p className="p-4 text-center text-[13px] text-muted-foreground sm:p-6">Loading…</p>
        ) : phone ? (
          rows.length === 0 ? (
            <p className="p-4 text-center text-[13px] text-muted-foreground sm:p-6">{emptyText}</p>
          ) : (
            <ul className="flex flex-col gap-2 p-2">
              {rows.map((d) => (
                <DriverCard key={d.id} driver={d} actions={renderActions(d)} />
              ))}
            </ul>
          )
        ) : (
          <DataTable columns={columns} rows={rows} rowKey={(d) => d.id} emptyText={emptyText} />
        )}
      </div>

      {/* These two close themselves after a save. One closed while still saving must
          not take down a window opened since, so each closes only its own. */}
      {dialog && (
        <DriverFormDialog
          open
          driver={dialog.driver}
          canEdit={isAdmin}
          onClose={() => setDialog((now) => (now === dialog ? null : now))}
        />
      )}

      {passwordDriver && (
        <SetPasswordDialog
          driver={passwordDriver}
          onClose={() => setPasswordFor((now) => (now === passwordFor ? null : now))}
        />
      )}

      {docsFor && (
        <DriverDocumentsDialog
          open
          driver={docsFor}
          canEdit={Boolean(isAdmin)}
          onClose={() => setDocsFor(null)}
        />
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={`Remove ${confirm?.name ?? ''}?`}
        body="This erases the roster row. Only possible while they have no delivery history — otherwise deactivate them instead."
        confirmLabel="Remove"
        busy={deleting}
        onCancel={() => setConfirm(null)}
        onConfirm={async () => {
          if (!confirm) return;
          setDeleting(true);
          await actions.remove(confirm);
          setDeleting(false);
          setConfirm(null);
        }}
      />
    </div>
  );
}
