/**
 * The building blocks of the rate card editor's four columns: the panel, a
 * selectable row, the "add from catalogue" dropdown, a quiet note and a quiet
 * link. Presentational only — no data, no state.
 */
import type { ReactNode } from 'react';
import { ChevronDownIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Step({
  n,
  title,
  action,
  footer,
  children,
}: {
  n: number;
  title: string;
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex min-h-[160px] flex-col overflow-hidden rounded-xl border bg-card md:min-h-[320px]">
      <div className="flex items-center gap-2 border-b bg-muted px-3 py-2.5">
        <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground">
          Step {n}
        </span>
        <h2 className="flex-1 truncate text-sm font-medium text-foreground">{title}</h2>
        {action}
      </div>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
      {footer && <div className="flex flex-col gap-2 border-t bg-muted/30 px-3 py-2">{footer}</div>}
    </section>
  );
}

/** Controls inside a row that handle their own clicks (the row's own button included). */
const INTERACTIVE = 'button, a, input, select, textarea, label, [role="button"], [role="switch"]';

export function Row({
  label,
  selected,
  meta,
  badges,
  actions,
  details,
  onClick,
}: {
  label: string;
  selected: boolean;
  meta?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  /** Read-only content under the row (it selects the row like the rest of it). */
  details?: ReactNode;
  onClick: () => void;
}) {
  return (
    // The whole row selects, not just its top line: a click anywhere that is not
    // on one of the row's own controls counts. The inner <button> stays the
    // keyboard and screen-reader target, so the div needs no role of its own.
    <div
      onClick={(e) => {
        if ((e.target as HTMLElement).closest(INTERACTIVE)) return;
        onClick();
      }}
      className={cn(
        'w-full cursor-pointer border-b border-l-2 last:border-b-0',
        selected ? 'border-l-primary bg-accent' : 'border-l-transparent hover:bg-muted',
      )}
    >
      <div className="flex w-full items-center gap-1">
        <button
          type="button"
          aria-pressed={selected}
          onClick={onClick}
          className="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-3 py-2.5 text-left"
        >
          <span className="flex w-full min-w-0 items-center gap-2">
            <span
              className={cn(
                'min-w-0 flex-1 truncate text-sm font-medium',
                selected ? 'text-primary' : 'text-foreground',
              )}
            >
              {label}
            </span>
            {badges}
          </span>
          {meta && <span className="font-mono text-[10px] text-muted-foreground">{meta}</span>}
        </button>
        {actions && <div className="flex shrink-0 items-center gap-1 pr-2">{actions}</div>}
      </div>
      {details && <div className="-mt-1 px-3 pb-2.5">{details}</div>}
    </div>
  );
}

const CREATE = '__create__';
const SEPARATOR = '__separator__';

/**
 * A dropdown of catalogue entries not on the card yet, optionally ending in a
 * separated "create a new one" choice. Hidden when there is nothing to offer.
 *
 * A native select rather than `@/ui` Select: the separator has to be a
 * disabled option, which that primitive cannot render.
 */
export function AddRow({
  label,
  options,
  onPick,
  createLabel,
  onCreate,
  disabled = false,
}: {
  label: string;
  options: Array<{ id: string; name: string }>;
  onPick: (id: string) => void;
  /** e.g. "+ Create a new service level…". Shown only with `onCreate`. */
  createLabel?: string;
  onCreate?: () => void;
  disabled?: boolean;
}) {
  if (options.length === 0 && !onCreate) return null;
  return (
    <div className="relative">
      <select
        aria-label={label}
        value=""
        disabled={disabled}
        onChange={(e) => {
          const v = e.target.value;
          if (v === CREATE) onCreate?.();
          else if (v && v !== SEPARATOR) onPick(v);
        }}
        className={cn(
          'h-9 w-full appearance-none rounded-md border border-input bg-field-fill py-1 pl-3 pr-8 text-sm text-foreground shadow-xs outline-none',
          'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50',
        )}
      >
        <option value="">{label}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
        {onCreate && options.length > 0 && (
          <option disabled value={SEPARATOR}>
            ──────────
          </option>
        )}
        {onCreate && <option value={CREATE}>{createLabel ?? '+ Create new…'}</option>}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-6 text-center text-[11px] text-muted-foreground">
      {children}
    </div>
  );
}

export function TextLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="self-start font-mono text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-sm:min-h-9"
    >
      {children}
    </button>
  );
}
