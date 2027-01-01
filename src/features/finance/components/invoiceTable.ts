import { cn } from '@/lib/utils';
import { NUM } from './invoice-panel/invoiceUi';

/* The two tables of the invoice screen: its jobs and its driver shifts. */

export const TH =
  'whitespace-nowrap border-b border-border bg-table-strip px-2.5 py-[9px] text-left text-[11.5px] font-semibold text-muted-foreground';
export const TD =
  'whitespace-nowrap border-b border-line-subtle px-2.5 py-[11px] align-top text-[13px] text-foreground';
export const TF =
  'whitespace-nowrap border-t border-border bg-muted px-2.5 py-[11px] text-[13px] font-bold text-foreground';
export const RIGHT = cn(NUM, 'text-right');
/** The money stays pinned to the right edge while the other columns scroll under it. */
export const PIN = 'sticky right-0 z-[1] shadow-[-1px_0_0_var(--line-subtle)]';
