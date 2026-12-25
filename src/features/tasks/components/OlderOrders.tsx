import { Button } from '@/ui';

interface OlderOrdersProps {
  /** Orders loaded so far, and all the server holds. */
  loaded: number;
  total: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  onLoadMore: () => void;
}

/**
 * Says that the table holds only the newest orders, and loads the next ones. Above the
 * table: the search, the filters and Select all work on the loaded orders alone.
 */
export function OlderOrders({ loaded, total, hasMore, loadingMore, loadMoreFailed, onLoadMore }: OlderOrdersProps) {
  if (!hasMore) return null;
  return (
    <span className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-muted-foreground">
        Newest {loaded} of {total} orders loaded
      </span>
      <Button variant="utility" size="sm" disabled={loadingMore} onClick={onLoadMore}>
        {loadingMore ? 'Loading…' : 'Load more'}
      </Button>
      {loadMoreFailed && <span className="text-destructive">Could not load more. Try again.</span>}
    </span>
  );
}
