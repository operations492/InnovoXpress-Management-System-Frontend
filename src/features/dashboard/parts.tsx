/* Small pieces several cards share. */
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { formatInZone } from '@/domain/businessTime';

interface RowProps {
  /** Opens a page; or `onClick` does something here. */
  to?: string;
  onClick?: () => void;
  /** A dot, an icon or a face. */
  lead?: ReactNode;
  children: ReactNode;
  /** The number, on the right. */
  value?: ReactNode;
  title?: string;
  className?: string;
}

const ROW = 'flex w-full items-center gap-2.5 rounded-md px-2 text-left text-foreground hover:bg-surface-soft';

/** One clickable line of a card. A real link where it opens a page, so middle-click works. */
export function CardRow({ to, onClick, lead, children, value, title, className }: RowProps) {
  const body = (
    <>
      {lead}
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {value !== undefined && <span className="shrink-0 font-semibold tabular-nums">{value}</span>}
    </>
  );
  const cls = cn(ROW, 'min-h-[37px]', className);
  if (to) {
    return (
      <Link to={to} title={title} className={cls}>
        {body}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} title={title} className={cn(cls, 'cursor-pointer')}>
      {body}
    </button>
  );
}

/* One clock for every "ago" on the page. It runs only while one is shown. */
let now = Date.now();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

function subscribe(onTick: () => void) {
  if (listeners.size === 0) {
    now = Date.now();
    timer = setInterval(() => {
      now = Date.now();
      for (const l of listeners) l();
    }, 30_000);
  }
  listeners.add(onTick);
  return () => {
    listeners.delete(onTick);
    if (listeners.size === 0) clearInterval(timer);
  };
}

/** Now, moving on every 30 seconds. */
export const useNow = () => useSyncExternalStore(subscribe, () => now);

/** "just now", "24 min ago", "3 h ago", "5 days ago". */
export function agoText(at: string | number, nowMs: number): string {
  const min = Math.floor((nowMs - new Date(at).getTime()) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

/** How long ago, moving on by itself, with the exact business time on hover. */
export function Ago({ at, className }: { at: string; className?: string }) {
  const nowMs = useNow();
  return (
    <time dateTime={at} title={formatInZone(at, { dateStyle: 'medium', timeStyle: 'short' })} className={className}>
      {agoText(at, nowMs)}
    </time>
  );
}
