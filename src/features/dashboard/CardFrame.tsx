import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Skeleton } from '@/components/ui/skeleton';

interface CardFrameProps {
  title: string;
  /** "View more": a page to open, or something to do on this one. */
  more?: string | (() => void);
  /** Extra text or controls between the title and View more. */
  aside?: ReactNode;
  loading?: boolean;
  failed?: boolean;
  empty?: boolean;
  /** No inner padding: tables and the map run to the border. */
  flush?: boolean;
  children?: ReactNode;
}

const MORE = 'shrink-0 cursor-pointer text-xs text-muted-foreground hover:text-primary hover:underline';

/** The frame every dashboard card shares: 37 px header, and a body that scrolls on its own. */
export function CardFrame({ title, more, aside, loading, failed, empty, flush, children }: CardFrameProps) {
  return (
    <section
      aria-label={title}
      className="relative flex h-full min-h-0 flex-col overflow-hidden rounded-[13px] border-[1.5px] border-border bg-card text-sm"
    >
      <header className="flex h-[37px] shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">{title}</h2>
        {aside}
        {typeof more === 'string' && (
          <Link to={more} className={MORE}>
            View more
          </Link>
        )}
        {typeof more === 'function' && (
          <button type="button" onClick={more} className={MORE}>
            View more
          </button>
        )}
      </header>
      <div className={cn('min-h-0 flex-1 overflow-auto', !flush && 'p-2.5')}>
        {failed ? (
          <Message>Could not load this card.</Message>
        ) : loading ? (
          <div className={cn('space-y-2.5', flush && 'p-2.5')} aria-label="Loading">
            <Skeleton className="h-7 w-full" />
            <Skeleton className="h-7 w-4/5" />
            <Skeleton className="h-7 w-3/5" />
          </div>
        ) : empty ? (
          <Message>No data found</Message>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

export function Message({ children }: { children: ReactNode }) {
  return <div className="grid h-full place-items-center p-4 text-center text-muted-foreground">{children}</div>;
}
