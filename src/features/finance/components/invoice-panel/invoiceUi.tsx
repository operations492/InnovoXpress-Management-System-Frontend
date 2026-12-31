/**
 * The invoice screen's shared look, taken from the approved mockup
 * (mockups/invoice-1002-redesign.html). The page and the three side-panel tabs
 * all use these, so a chip or a table header looks the same everywhere on the
 * screen. Presentation only: nothing here fetches or decides anything.
 */
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Card surface: white, hairline border, 14px radius, the mockup's soft two-layer shadow. */
export const CARD =
  'rounded-[14px] border border-border bg-card shadow-[0_1px_2px_rgba(26,26,46,.04),0_8px_24px_rgba(26,26,46,.05)]';

/** A card inside a card: an address, a proof of delivery, a quote. */
export const SUBCARD = 'rounded-xl border border-border bg-card px-3.5 py-3';

/** Every number on the screen: mono with tabular figures, so columns line up. */
export const NUM = 'font-mono tabular-nums';

/** The compact table the mockup calls "terms" (waiting, items, history). */
export const T_TH =
  'border-b border-border px-2 py-1.5 text-left text-[11.5px] font-semibold whitespace-nowrap text-muted-foreground';
export const T_TD = 'border-b border-line-subtle px-2 py-1.5 align-top text-[12.5px] text-foreground';

/** Small uppercase mono heading over a block ("BILL TO", "WAITING", "ORDER"). */
export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p
      className={cn(
        'mb-2.5 font-mono text-[11px] uppercase tracking-[0.08em] text-muted-foreground',
        className,
      )}
    >
      {children}
    </p>
  );
}

export type ChipTone = 'sky' | 'up' | 'down' | 'green' | 'amber' | 'same' | 'level' | 'danger';

const CHIP: Record<ChipTone, string> = {
  sky: 'bg-tag-info text-tag-info-text',
  /** Charged more than the rate card. */
  up: 'bg-tag-warning text-tag-warning-text',
  /** Charged less than the rate card. */
  down: 'bg-tag-success text-tag-success-text',
  green: 'bg-tag-success text-tag-success-text',
  amber: 'bg-tag-warning text-tag-warning-text',
  same: 'bg-muted text-muted-foreground',
  level: 'bg-accent text-primary',
  danger: 'bg-tag-danger text-tag-danger-text',
};

export function Chip({
  tone = 'same',
  title,
  className,
  children,
}: {
  tone?: ChipTone;
  title?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] px-[7px] py-0.5 text-[11.5px] font-semibold',
        CHIP[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A count beside a heading or a tab ("Jobs on this invoice 3"). */
export function CountChip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-border bg-muted px-[7px] font-mono text-[11.5px] font-semibold text-body">
      {children}
    </span>
  );
}

/** Marks a control only admins see. */
export function AdminTag() {
  return (
    <span className="rounded-[5px] bg-accent px-[5px] py-px text-[10px] font-bold uppercase tracking-[0.04em] text-primary">
      Admin
    </span>
  );
}

/** Which chip a charged-minus-card difference gets: more is amber, less is green. */
export function diffTone(delta: number): ChipTone {
  const cents = Math.round(delta * 100);
  return cents > 0 ? 'up' : cents < 0 ? 'down' : 'same';
}
