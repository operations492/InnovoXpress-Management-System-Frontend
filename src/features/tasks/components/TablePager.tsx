import { Button } from '@/ui';

interface TablePagerProps {
  page: number;
  pageCount: number;
  /** Rows after the filters: the ones the pages are cut from. */
  count: number;
  pageSize: number;
  onPage: (page: number) => void;
}

/** Under the orders table: the pages of what is loaded. On the left, because pop-ups lie over the right corner. */
export function TablePager({ page, pageCount, count, pageSize, onPage }: TablePagerProps) {
  if (pageCount <= 1) return null;
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, count);

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
      <span>
        <b className="font-semibold text-foreground">{first}</b>–
        <b className="font-semibold text-foreground">{last}</b> of{' '}
        <b className="font-semibold text-foreground">{count}</b>
      </span>
      <span className="flex items-center gap-2">
        <Button variant="utility" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          Previous
        </Button>
        <span className="font-mono text-[11px]">
          {page} / {pageCount}
        </span>
        <Button variant="utility" size="sm" disabled={page >= pageCount} onClick={() => onPage(page + 1)}>
          Next
        </Button>
      </span>
    </div>
  );
}
