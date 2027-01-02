import { useMemo } from 'react';
import { AlertBell } from '@/components/alerts/AlertBell';
import { useLocation, useNavigate } from 'react-router-dom';
import logo from '@/assets/logo.png';
import logoLight from '@/assets/logo-light.png';
import { ThemeMenuItems } from '@/components/ThemeSwitch';
import { useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Avatar, Icon } from '@/ui';
import type { IconName } from '@/ui';
import { useAuth } from '@/state/AuthProvider';
import { shiftWarnings } from '@/domain/shifts';
import { useServerNow, useShiftsLive } from '@/features/shifts/live';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

interface NavEntry {
  key: string;
  label: string;
  icon: IconName;
  path: string;
  /** Hidden from anyone who is not an admin. */
  adminOnly?: boolean;
}

/**
 * Finance destinations, shared by the desktop dropdown and the phone menu.
 * The whole section is admin-only (Clients included).
 */
const FINANCE: { label: string; icon: IconName; path: string }[] = [
  { label: 'Clients', icon: 'building', path: '/finance/clients' },
  // Billing next, because it is the thing people come to Finance for; the
  // catalogues below it are set up once and rarely revisited.
  { label: 'Invoices', icon: 'receipt', path: '/finance/invoices' },
  { label: 'Quotes', icon: 'note', path: '/finance/quotes' },
  { label: 'Additional Services', icon: 'receipt', path: '/finance/additional-services' },
  { label: 'Freight Items', icon: 'box', path: '/finance/freight-items' },
  { label: 'Service Levels', icon: 'truck', path: '/finance/service-levels' },
  { label: 'Service Zones', icon: 'map', path: '/finance/service-zones' },
  { label: 'Rate Cards', icon: 'chart', path: '/finance/rate-cards' },
];

/** Top-level nav (Iris shell). Every entry is a real route; Finance is the dropdown after them. */
const NAV: NavEntry[] = [
  { key: 'dashboard', label: 'Dashboard', icon: 'grid', path: '/dashboard' },
  { key: 'consignments', label: 'Consignments', icon: 'package', path: '/tasks' },
  { key: 'drivers', label: 'Drivers', icon: 'users', path: '/drivers' },
  { key: 'shifts', label: 'Shifts', icon: 'clock', path: '/shifts' },
  { key: 'chat', label: 'Chat', icon: 'message', path: '/chat' },
  { key: 'map', label: 'Map', icon: 'map', path: '/map' },
  { key: 'users', label: 'Users', icon: 'users', path: '/users', adminOnly: true },
];

/** How many customer shifts need somebody. On the same clock as the warnings on their page. */
function ShiftCount({ className }: { className?: string }) {
  const live = useShiftsLive().data;
  const now = useServerNow(live?.clockOffsetMs, 30_000);
  const count = live?.shifts.filter((s) => shiftWarnings(s, now).length > 0).length ?? 0;
  if (count === 0) return null;
  return (
    <span
      title={`${count} ${count === 1 ? 'shift needs' : 'shifts need'} attention`}
      className={cn(
        'inline-grid h-[17px] min-w-[17px] place-items-center rounded-full bg-[var(--accent-fill)] px-1 align-middle text-[10px] font-bold leading-none text-on-accent',
        className,
      )}
    >
      {count > 99 ? '99+' : count}
    </span>
  );
}

export function TopNav() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { user, signOut } = useAuth();
  const { dark } = useTheme();

  /**
   * Hiding a tab is presentation, not security — the bundle is public and
   * anyone can type /users or /finance/*. The enforcement is the backend
   * refusing those calls from a non-admin; `AdminOnlyRoute` only keeps an
   * operator off a page that cannot load.
   */
  const isAdmin = user.role === 'admin';
  const nav = useMemo(() => NAV.filter((n) => !n.adminOnly || isAdmin), [isAdmin]);

  return (
    <header className="sticky top-0 z-20 flex h-[58px] flex-none items-center gap-1 border-b bg-card px-3 sm:px-5">
      {/* Phones and portrait tablets: every destination behind one button.
          The full row below needs about 920px, so it only shows from `lg`. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="Menu"
            className="mr-1 rounded-md p-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 lg:hidden"
          >
            <Icon name="menu" size={20} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-60">
          {nav.map((n) => (
            <DropdownMenuItem
              key={n.key}
              onSelect={() => navigate(n.path)}
              className={cn(pathname.startsWith(n.path) && 'font-semibold text-primary')}
            >
              <Icon name={n.icon} size={15} />
              {n.label}{' '}
              {n.key === 'shifts' && <ShiftCount className="ml-auto" />}
            </DropdownMenuItem>
          ))}
          {isAdmin && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] uppercase tracking-wide text-muted-foreground">
                Finance
              </DropdownMenuLabel>
              {FINANCE.map((f) => (
                <DropdownMenuItem
                  key={f.path}
                  onSelect={() => navigate(f.path)}
                  className={cn(pathname.startsWith(f.path) && 'font-semibold text-primary')}
                >
                  <Icon name={f.icon} size={15} />
                  {f.label}
                </DropdownMenuItem>
              ))}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Brand */}
      <div className="flex items-center pr-4">
        {/* The wordmark is 385x72; 28px tall keeps it crisp inside the 58px bar. */}
        <img src={dark ? logoLight : logo} alt="Innovo Xpress" className="h-7 w-auto select-none" draggable={false} />
      </div>

      {/* Primary nav */}
      <nav className="hidden items-center gap-0.5 lg:flex">
        {nav.map((n) => {
          const active = pathname.startsWith(n.path);
          return (
            <button
              key={n.key}
              type="button"
              onClick={() => navigate(n.path)}
              className={cn(
                'relative rounded-md px-3 py-2 text-[13.5px] font-medium transition-colors',
                active
                  ? 'text-primary after:absolute after:inset-x-3 after:-bottom-[11px] after:h-[2.5px] after:rounded-full after:bg-accent-mark'
                  : 'text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              {n.label}{' '}
              {n.key === 'shifts' && <ShiftCount className="ml-0.5" />}
            </button>
          );
        })}

        {/* Finance — the first nav section with a dropdown. Admin-only. */}
        {isAdmin && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  'relative flex items-center gap-1 rounded-md px-3 py-2 text-[13.5px] font-medium outline-none transition-colors',
                  'focus-visible:ring-2 focus-visible:ring-ring/50',
                  pathname.startsWith('/finance')
                    ? 'text-primary after:absolute after:inset-x-3 after:-bottom-[11px] after:h-[2.5px] after:rounded-full after:bg-accent-mark'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                Finance
                <Icon name="chevronRight" size={13} className="rotate-90 opacity-70" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              {FINANCE.map((f) => (
                <DropdownMenuItem key={f.path} onSelect={() => navigate(f.path)}>
                  <Icon name={f.icon} size={15} />
                  {f.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </nav>

      <div className="flex-1" />
      <AlertBell />

      {/* Who is signed in, and the only way to sign out. */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`Signed in as ${user.name}`}
            className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Avatar name={user.name} size={32} />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60">
          <DropdownMenuLabel>
            <span className="block text-[13px] font-semibold text-foreground">{user.name}</span>
            <span className="block font-mono text-[11px] font-normal text-muted-foreground">
              {user.email}
            </span>
            <span className="mt-1 inline-block rounded-full bg-accent-tint px-2 py-0.5 text-[10.5px] font-medium text-primary">
              {user.role}
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => navigate('/profile')}
            className={cn(pathname === '/profile' && 'font-semibold text-primary')}
          >
            <Icon name="user" size={15} />
            My profile
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <ThemeMenuItems />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>
            <Icon name="logout" size={15} />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
