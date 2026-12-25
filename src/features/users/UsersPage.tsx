import { useCallback, useMemo, useState } from 'react';
import { Badge, Button, ConfirmDialog, DataTable, Icon, IconButton, Input, Popover, Select } from '@/ui';
import type { ColumnDef } from '@/ui';
import type { UserDto } from '@/lib/api';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useAuth } from '@/state/AuthProvider';
import { useUsersStore } from '@/store/UsersProvider';
import { useUserActions } from './hooks/useUserActions';
import { UserFormDialog } from './components/UserFormDialog';
import { ROLE_OPTIONS } from './userSchema';

const ROLE_TONE: Record<string, 'accent' | 'neutral' | 'info'> = {
  admin: 'accent',
  operator: 'info',
  driver: 'neutral',
};

const EMPTY_TEXT = 'No users match those filters';

/** Shared by the table's Role column and the phone card. */
function RoleBadge({ role }: { role: string }) {
  return <Badge tone={ROLE_TONE[role] ?? 'neutral'}>{role}</Badge>;
}

/** Shared by the table's Status column and the phone card. */
function UserStatus({ active }: { active: boolean }) {
  return active ? (
    <span className="flex items-center gap-1.5 text-[12.5px] text-success">
      <span className="inline-block size-2 rounded-full bg-success" />
      Active
    </span>
  ) : (
    <span className="flex items-center gap-1.5 text-[12.5px] text-muted-foreground">
      <span className="inline-block size-2 rounded-full bg-muted-foreground/50" />
      Inactive
    </span>
  );
}

type RowActionProps = {
  user: UserDto;
  isSelf: boolean;
  onEdit: () => void;
  onToggleActive: () => void;
  onDelete: () => void;
};

type UserAction = {
  key: 'edit' | 'toggle' | 'delete';
  label: string;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
  run: () => void;
};

/**
 * What each row action is and when it is allowed — the single source for both
 * the desktop menu and the phone card buttons, so the two can never disagree.
 */
function userActions({ user, isSelf, onEdit, onToggleActive, onDelete }: RowActionProps): UserAction[] {
  return [
    { key: 'edit', label: 'Edit', run: onEdit },
    {
      key: 'toggle',
      label: user.active ? 'Deactivate' : 'Reactivate',
      // The server refuses this too; the point here is not to offer an
      // action that cannot succeed.
      disabled: isSelf,
      hint: isSelf ? 'You cannot deactivate yourself' : undefined,
      run: onToggleActive,
    },
    {
      key: 'delete',
      label: 'Delete…',
      danger: true,
      disabled: isSelf,
      hint: isSelf ? 'You cannot delete yourself' : undefined,
      run: onDelete,
    },
  ];
}

/**
 * The phone card's actions as visible buttons — a lone ▾ in an empty card
 * footer is easy to miss. Same actions, handlers and disabled rules as the menu.
 */
function RowButtons(props: RowActionProps) {
  return (
    <>
      {userActions(props).map((a) =>
        a.key === 'delete' ? (
          <Button
            key={a.key}
            variant="ghost"
            size="sm"
            aria-label={`Delete ${props.user.name}`}
            disabled={a.disabled}
            title={a.hint}
            onClick={a.run}
          >
            <Icon name="trash" size={14} />
          </Button>
        ) : (
          <Button
            key={a.key}
            variant="ghost"
            size="sm"
            disabled={a.disabled}
            title={a.hint}
            onClick={a.run}
          >
            {a.label}
          </Button>
        ),
      )}
    </>
  );
}

/**
 * Module scope, not nested inside UsersPage — a component declared inside
 * another is a fresh type on every render, so React unmounts and remounts it
 * and the popover would slam shut whenever the page re-rendered.
 */
function RowActions(props: RowActionProps) {
  const { user } = props;
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);

  return (
    <Popover
      open={open}
      onClose={close}
      align="right"
      width={200}
      trigger={
        <IconButton
          size="sm"
          title="Actions"
          active={open}
          aria-label={`Actions for ${user.name}`}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="text-xs">▾</span>
        </IconButton>
      }
    >
      <div className="py-1">
        {userActions(props).map((a) => (
          <MenuItem
            key={a.key}
            label={a.label}
            danger={a.danger}
            disabled={a.disabled}
            hint={a.hint}
            onClick={() => {
              close();
              a.run();
            }}
          />
        ))}
      </div>
    </Popover>
  );
}

export function UsersPage() {
  const { user: me } = useAuth();
  const store = useUsersStore();
  const actions = useUserActions();
  const phone = useMediaQuery(PHONE_QUERY);

  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [dialog, setDialog] = useState<{ mode: 'create' | 'edit'; user: UserDto | null } | null>(null);
  const [confirm, setConfirm] = useState<UserDto | null>(null);
  const [deleting, setDeleting] = useState(false);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return store.users.filter((u) => {
      // Driver logins are managed with the driver, on the Drivers page.
      if (u.role === 'driver') return false;
      if (!showInactive && !u.active) return false;
      if (role && u.role !== role) return false;
      if (!needle) return true;
      return u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle);
    });
  }, [store.users, q, role, showInactive]);

  /**
   * One row-actions renderer for both the table's last column and the phone card footer.
   * The table keeps the compact ▾ menu; a phone card (`asButtons`) shows the same
   * actions as visible buttons.
   */
  const renderActions = useCallback(
    (u: UserDto, asButtons = false) => {
      const props: RowActionProps = {
        user: u,
        isSelf: u.id === me.id,
        onEdit: () => setDialog({ mode: 'edit', user: u }),
        onToggleActive: () => void actions.setActive(u, !u.active),
        onDelete: () => setConfirm(u),
      };
      return (
        // `contents` adds no box; it only lets the phone tap-target rule reach the trigger.
        <span className="contents max-sm:[&_button]:min-h-9 max-sm:[&_button]:min-w-9">
          {asButtons ? <RowButtons {...props} /> : <RowActions {...props} />}
        </span>
      );
    },
    [me.id, actions],
  );

  const columns = useMemo<ColumnDef<UserDto>[]>(
    () => [
      {
        key: 'name',
        header: 'Name',
        render: (u) => (
          <span className="flex flex-col">
            <span className="text-[13.5px] text-foreground">
              {u.name}
              {u.id === me.id && <span className="ml-1.5 text-[11px] text-muted-foreground">(you)</span>}
            </span>
            <span className="font-mono text-[11.5px] text-muted-foreground">{u.email}</span>
          </span>
        ),
      },
      {
        key: 'role',
        header: 'Role',
        width: 110,
        render: (u) => <RoleBadge role={u.role} />,
      },
      {
        key: 'status',
        header: 'Status',
        width: 110,
        render: (u) => <UserStatus active={u.active} />,
      },
      {
        key: '__actions',
        header: '',
        width: 56,
        align: 'right',
        render: (u) => renderActions(u),
      },
    ],
    [me.id, renderActions],
  );

  /**
   * Courtesy only. The real protection is the backend refusing every call this
   * page makes from a non-admin — it ships in a public bundle and anyone can
   * navigate to it.
   *
   * Placed AFTER every hook: an early return above them would make an admin and
   * a non-admin render different numbers of hooks, and React would throw the
   * moment a role changed.
   */
  if (me.role !== 'admin') {
    return (
      <div className="p-3 sm:p-6">
        <div className="mx-auto max-w-md rounded-xl border border-border bg-card p-6 text-center sm:p-8">
          <Icon name="users" size={22} />
          <h1 className="mt-3 font-display text-[17px] font-bold text-foreground">Not available</h1>
          <p className="mt-1 text-[13px] text-muted-foreground">
            User management is restricted to administrators.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-3 sm:gap-4 sm:p-4">
      <div>
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">Users</h1>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          Admins and operators. Drivers' phone-app logins are on the Drivers page.
        </p>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted px-3 py-3 sm:px-4 max-sm:[&>button]:min-h-9">
          <span className="min-w-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            {rows.length} of {store.users.length}
          </span>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<Icon name="plus" size={15} />}
            onClick={() => setDialog({ mode: 'create', user: null })}
          >
            New user
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border p-2 max-sm:[&>button]:min-h-9">
          {/* Full row on phones; the wrapper caps it at the old 260px from sm up. */}
          <div className="w-full sm:w-[260px]">
            <Input
              icon={<Icon name="search" size={15} />}
              placeholder="Search name or email"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <Select
            options={[{ value: '', label: 'All roles' }, ...ROLE_OPTIONS]}
            value={role}
            onChange={(e) => setRole(e.target.value)}
            style={{ maxWidth: 160 }}
          />
          <Button
            variant={showInactive ? 'primary' : 'utility'}
            size="sm"
            onClick={() => setShowInactive((s) => !s)}
          >
            {showInactive ? 'Showing inactive' : 'Show inactive'}
          </Button>
        </div>

        {store.error ? (
          <div className="px-4 py-10 text-center text-[13px] text-danger">
            Could not load users: {store.error.message}
          </div>
        ) : store.loading ? (
          <div className="px-4 py-10 text-center text-[13px] text-muted-foreground">Loading…</div>
        ) : phone ? (
          // Phones get cards: in the table the row actions and status sit off-screen to the right.
          rows.length === 0 ? (
            <div className="px-4 py-10 text-center text-[13px] text-muted-foreground">{EMPTY_TEXT}</div>
          ) : (
            <ul className="flex flex-col gap-2 p-2">
              {rows.map((u) => (
                <li key={u.id} className="rounded-lg border bg-card p-3 text-[12.5px] shadow-xs">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-semibold text-foreground">
                        {u.name}
                        {u.id === me.id && (
                          <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">(you)</span>
                        )}
                      </div>
                      <div className="truncate font-mono text-[11px] text-muted-foreground">{u.email}</div>
                    </div>
                    <RoleBadge role={u.role} />
                  </div>
                  <div className="mt-2 truncate">
                    <UserStatus active={u.active} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center justify-end gap-1 border-t pt-2">
                    {renderActions(u, true)}
                  </div>
                </li>
              ))}
            </ul>
          )
        ) : (
          <DataTable<UserDto>
            columns={columns}
            rows={rows}
            rowKey={(u) => u.id}
            emptyText={EMPTY_TEXT}
          />
        )}
      </div>

      {dialog && (
        <UserFormDialog
          open
          mode={dialog.mode}
          user={dialog.user}
          isSelf={dialog.user?.id === me.id}
          onClose={() => setDialog(null)}
          onCreate={actions.create}
          onUpdate={(id, payload) => actions.update(id, payload)}
        />
      )}

      <ConfirmDialog
        open={confirm !== null}
        title={`Delete ${confirm?.name ?? ''}?`}
        busy={deleting}
        body={
          <>
            <p>Their login is removed immediately and they can no longer sign in.</p>
            {confirm?.driver && (
              <p className="mt-2">
                Their <strong>driver record and delivery history are kept</strong> — consignments must
                keep showing who carried them. Deactivate instead if they may return.
              </p>
            )}
          </>
        }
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

function MenuItem({
  label,
  onClick,
  danger,
  disabled,
  hint,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={hint}
      className={[
        // Taller rows on phones so each item is a comfortable tap target.
        'flex w-full items-center px-3 py-2.5 text-left text-[13px] transition-colors sm:py-1.5',
        disabled
          ? 'cursor-not-allowed text-muted-foreground/50'
          : danger
            ? 'text-danger hover:bg-danger/10'
            : 'text-body hover:bg-muted',
      ].join(' ')}
    >
      {label}
    </button>
  );
}
