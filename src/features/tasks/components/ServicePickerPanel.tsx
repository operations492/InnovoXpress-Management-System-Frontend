import type { ComponentProps, ReactNode } from 'react';
import { Button, Checkbox, Icon, Input } from '@/ui';
import { PopoverContent } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

/*
 * The look of a services picker, shared by the consignment form's Additional
 * services field and the invoice Price tab's Add service, so the two cannot
 * drift apart: the select-like trigger, the panel with its search box,
 * scrolling list and footer, the section headings and the tick-box rows.
 *
 * Presentation only. What is listed, what a tick does and where the data comes
 * from stay with each caller, which also owns the Radix <Popover modal> these
 * sit in (ClientServicesField says why it is the Radix one, and why modal).
 */

const money = (n: number) => `$${n.toFixed(2)}`;

export type ServicePickerTriggerProps = Omit<ComponentProps<'button'>, 'type'> & {
  open: boolean;
  /** Placeholder styling, for while nothing is picked. */
  muted: boolean;
};

/** The select-like box that opens the panel. Goes inside PopoverTrigger asChild. */
export function ServicePickerTrigger({
  open,
  muted,
  disabled,
  className,
  children,
  ...rest
}: ServicePickerTriggerProps) {
  return (
    <button
      // First, so the trigger's own type and popup role win over the Slot's.
      {...rest}
      type="button"
      disabled={disabled}
      aria-haspopup="listbox"
      className={cn(
        'flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-field-fill px-3 text-sm text-foreground shadow-xs outline-none transition-colors',
        'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        open && 'border-ring ring-[3px] ring-ring/50',
        disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      <span className={cn('truncate', muted && 'text-muted-foreground')}>{children}</span>
      <Icon
        name="chevronRight"
        size={15}
        className={cn(
          'shrink-0 text-muted-foreground transition-transform',
          open ? '-rotate-90' : 'rotate-90',
        )}
      />
    </button>
  );
}

/** The panel: search box, the scrolling list (children), and the footer. */
export function ServicePickerContent({
  query,
  onQueryChange,
  count,
  onClear,
  onDone,
  notice,
  children,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  /** How many are ticked, for the footer. */
  count: number;
  onClear: () => void;
  onDone: () => void;
  /** Said between the search box and the list — why nothing more can be ticked, say. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  return (
    /* The min width is capped at the viewport, so on a 360px phone the panel
       narrows instead of running off the screen. */
    <PopoverContent
      align="start"
      collisionPadding={8}
      className="w-(--radix-popover-trigger-width) min-w-[min(340px,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] gap-0 p-0"
    >
      <div className="flex flex-col">
        <div className="border-b border-border p-2">
          <Input
            autoFocus
            icon={<Icon name="search" size={15} />}
            placeholder="Search services"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>

        {notice}

        <div className="max-h-[40dvh] overflow-y-auto overscroll-contain sm:max-h-[300px]">
          {children}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2">
          <span className="min-w-0 truncate font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
            {count} selected
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button variant="ghost" size="sm" onClick={onClear} disabled={count === 0}>
              Clear all
            </Button>
            <Button variant="utility" size="sm" onClick={onDone}>
              Done
            </Button>
          </div>
        </div>
      </div>
    </PopoverContent>
  );
}

/** Loading, or the list could not be read: in place of the whole list. */
export function ServicePickerStatus({ error, children }: { error?: boolean; children: ReactNode }) {
  return (
    <p
      className={
        error
          ? 'px-3 py-6 text-center text-sm text-destructive'
          : 'px-3 py-6 text-center text-sm text-muted-foreground'
      }
    >
      {children}
    </p>
  );
}

/** A section with nothing to list. */
export function ServicePickerEmpty({ children }: { children: ReactNode }) {
  return <p className="px-3 py-2 text-xs text-muted-foreground">{children}</p>;
}

/** Something the operator should know before ticking — in amber, with a bell. */
export function ServicePickerWarning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-1.5 px-3 py-2 text-xs text-notice-warning-text">
      <Icon name="bell" size={13} className="mt-px shrink-0" />
      {children}
    </p>
  );
}

/** A section heading, pinned while its rows scroll beneath it. */
export function ServicePickerHeading({ children }: { children: ReactNode }) {
  return (
    <div className="sticky top-0 border-b bg-muted px-3 py-1.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
      {children}
    </div>
  );
}

/**
 * Where a row's price comes from: `card` for a customer's own (or a rate
 * card's) price, `standard` for the catalogue's standard one.
 */
export interface ServicePickerTag {
  text: string;
  tone: 'card' | 'standard';
}

const TAG_CLASS: Record<ServicePickerTag['tone'], string> = {
  card: 'shrink-0 rounded bg-accent-tint px-1.5 py-0.5 text-[10px] font-medium text-primary',
  standard:
    'shrink-0 rounded bg-foreground/5 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground',
};

const ROW_CLASS =
  'flex cursor-pointer items-center gap-2.5 px-3 py-2 transition-colors hover:bg-muted md:py-1.5';
const ROW_DISABLED_CLASS = 'flex cursor-not-allowed items-center gap-2.5 px-3 py-2 opacity-60 md:py-1.5';

/** One tick-box row: name, an optional note, the price, and where it comes from. */
export function ServicePickerRow({
  name,
  rate,
  checked,
  disabled,
  note,
  tag,
  onToggle,
}: {
  name: string;
  rate: number;
  checked: boolean;
  disabled?: boolean;
  /** Said after the name — why the box cannot be changed, say. */
  note?: string | null;
  tag?: ServicePickerTag | null;
  onToggle: (on: boolean) => void;
}) {
  return (
    <label className={disabled ? ROW_DISABLED_CLASS : ROW_CLASS}>
      <Checkbox checked={checked} disabled={disabled} onChange={(e) => onToggle(e.target.checked)} />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{name}</span>
      {note && <span className="shrink-0 text-[11px] text-muted-foreground">{note}</span>}
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{money(rate)}</span>
      {tag && <span className={TAG_CLASS[tag.tone]}>{tag.text}</span>}
    </label>
  );
}
