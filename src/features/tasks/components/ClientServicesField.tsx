import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/ui';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { api } from '@/lib/api';
import {
  ServicePickerContent,
  ServicePickerEmpty,
  ServicePickerHeading,
  ServicePickerRow,
  ServicePickerStatus,
  ServicePickerTrigger,
  ServicePickerWarning,
  type ServicePickerTag,
} from './ServicePickerPanel';

/*
 * Additional services on an order — the charges a job can be billed on top of
 * the freight. A dropdown, so the form stays one line tall until it is opened.
 *
 * What the dropdown offers depends on whether a customer has been picked:
 *
 *  - No customer: the STANDARD list — every manual charge in the catalogue that
 *    has a standard price, at that price.
 *  - A customer: THEIR list first — the charges their active rate card prices,
 *    at their price — and the standard list underneath, minus anything already
 *    in theirs, so nothing appears twice.
 *
 * Card prices are per service level, so their list follows the order's level
 * and shows only the standard list until a level is picked.
 *
 * A charge with no price anywhere (no standard price and not on the customer's
 * card) is never offered: ticking it could only ever bill $0.00.
 *
 * Charges the SYSTEM decides, like After Hours, never appear — offering one as
 * a tick-box would invite an operator to disagree with the clock.
 *
 * Only the ids are stored against the order. What is shown here is today's
 * price; what is billed is read when the job is invoiced, as the customer's
 * card price where they have one and the standard price otherwise — which is
 * exactly how a standard-list charge on a customer's order will bill.
 */

export interface ClientServicesFieldProps {
  /** Null when no customer is picked; the standard list is offered instead. */
  clientId: string | null;
  /** The order's service level; card prices are per level, so none means none. */
  serviceLevelId?: string | null;
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}

interface Row {
  id: string;
  name: string;
  rate: number;
  /** True when the price is this customer's own rather than the standard one. */
  theirs: boolean;
}

const money = (n: number) => `$${n.toFixed(2)}`;

const THEIR_PRICE: ServicePickerTag = { text: 'their price', tone: 'card' };

export function ClientServicesField({
  clientId,
  serviceLevelId,
  value,
  onChange,
  disabled,
}: ClientServicesFieldProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');

  // Inactive ones are fetched too, only so a charge retired after it was ticked
  // can still be named on its chip instead of showing as a bare id.
  const catalogue = useQuery({
    queryKey: ['serviceCatalogue'],
    queryFn: () => api.listAdditionalServices({ includeInactive: true }),
  });

  const theirs = useQuery({
    queryKey: ['clientServices', clientId, serviceLevelId ?? null],
    queryFn: () => api.listClientServices(clientId as string, serviceLevelId ?? null),
    enabled: Boolean(clientId),
  });

  const all = useMemo(() => catalogue.data ?? [], [catalogue.data]);

  const theirRows: Row[] = useMemo(
    () =>
      clientId
        ? (theirs.data?.services ?? []).map((s) => ({
            id: s.id,
            name: s.name,
            rate: s.rate,
            theirs: s.override,
          }))
        : [],
    [clientId, theirs.data],
  );

  const standardRows: Row[] = useMemo(() => {
    const theirIds = new Set(theirRows.map((r) => r.id));
    return all
      .filter(
        (s) =>
          s.active && s.trigger === 'MANUAL' && s.defaultRate !== null && !theirIds.has(s.id),
      )
      .map((s) => ({ id: s.id, name: s.name, rate: s.defaultRate as number, theirs: false }));
  }, [all, theirRows]);

  const q = query.trim().toLowerCase();
  const match = (r: Row) => !q || r.name.toLowerCase().includes(q);

  // Every row the dropdown lists, by id. The two lists never share an id (the
  // standard one drops anything in theirs), and theirs goes in last regardless,
  // so a charge resolves to the customer's price before the standard one.
  const offered = useMemo(
    () => new Map([...standardRows, ...theirRows].map((r) => [r.id, r] as const)),
    [standardRows, theirRows],
  );
  const nameOf = (id: string) => all.find((s) => s.id === id)?.name ?? id;

  /*
   * Ticked earlier but no longer offered — retired, or its price was removed.
   * The chip stays, marked, rather than vanishing: silently losing a charge from
   * an order someone already saved is how a job gets under-billed.
   */
  const isOrphan = (id: string) => !catalogue.isPending && !offered.has(id);

  const toggle = (id: string, on: boolean) =>
    onChange(on ? [...new Set([...value, id])] : value.filter((x) => x !== id));

  const option = (r: Row) => (
    <ServicePickerRow
      key={r.id}
      name={r.name}
      rate={r.rate}
      checked={value.includes(r.id)}
      tag={r.theirs ? THEIR_PRICE : null}
      onToggle={(on) => toggle(r.id, on)}
    />
  );

  const count = value.length;
  const loading = catalogue.isPending || (Boolean(clientId) && theirs.isPending);

  /*
   * A chip's price is read from the dropdown's own rows, so the two cannot
   * disagree. None while either list loads — otherwise a chip would flash the
   * standard price before the customer's own arrives — and none for a charge no
   * longer offered: a chip with no price beats one that says $0.00.
   */
  const priceOf = (id: string): number | null => {
    if (loading) return null;
    const rate = offered.get(id)?.rate;
    return typeof rate === 'number' && Number.isFinite(rate) ? rate : null;
  };

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">Additional services</span>

      {/*
        The Radix popover, NOT the hand-rolled one in @/ui. This field lives
        inside a Radix modal (the new-order card and the edit modal both are),
        and that modal makes everything outside itself inert: pointer-events off
        on <body> and a focus trap. The @/ui popover portals its panel to <body>,
        so every click fell through it and read as "outside", closing the list
        before a box could be ticked. Radix layers know about each other — a
        Radix popover inside a Radix dialog stays clickable and focusable.

        `modal` so the list scrolls with the mouse wheel: the dialog's scroll
        lock swallows wheel events outside itself, and the panel is portalled
        outside it. A modal popover's own lock outranks the dialog's while open.
      */}
      <Popover modal open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <ServicePickerTrigger open={open} muted={count === 0} disabled={disabled}>
            {count === 0 ? 'Select services…' : `${count} service${count > 1 ? 's' : ''} selected`}
          </ServicePickerTrigger>
        </PopoverTrigger>
        <ServicePickerContent
          query={query}
          onQueryChange={setQuery}
          count={count}
          onClear={() => onChange([])}
          onDone={() => setOpen(false)}
        >
          {loading ? (
            <ServicePickerStatus>Loading…</ServicePickerStatus>
          ) : (
            <>
              {/* ---------------------------------------- the customer's own */}
              {clientId && (
                <>
                  <ServicePickerHeading>
                    {theirs.data?.rateCard
                      ? `Their rate card · ${theirs.data.rateCard.name}`
                      : 'Their rate card'}
                  </ServicePickerHeading>
                  {theirs.data?.problem ? (
                    <ServicePickerWarning>{theirs.data.problem}</ServicePickerWarning>
                  ) : theirRows.filter(match).length === 0 ? (
                    <ServicePickerEmpty>
                      {!serviceLevelId
                        ? 'Pick a service level to see their prices.'
                        : q
                          ? 'Nothing matches.'
                          : 'No charges are priced on their card.'}
                    </ServicePickerEmpty>
                  ) : (
                    theirRows.filter(match).map(option)
                  )}
                </>
              )}

              {/* ---------------------------------------- the standard list */}
              <ServicePickerHeading>
                {clientId ? 'Standard list · billed at the standard price' : 'Standard list'}
              </ServicePickerHeading>
              {standardRows.filter(match).length === 0 ? (
                <ServicePickerEmpty>
                  {q
                    ? 'Nothing matches.'
                    : clientId
                      ? 'Every priced charge is already in their list above.'
                      : 'No charges in the catalogue have a standard price yet.'}
                </ServicePickerEmpty>
              ) : (
                standardRows.filter(match).map(option)
              )}
            </>
          )}
        </ServicePickerContent>
      </Popover>

      {/* Selected chips, removable without opening the dropdown. */}
      {count > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {value.map((id) => {
            const orphan = isOrphan(id);
            const price = priceOf(id);
            return (
              <span
                key={id}
                title={orphan ? 'No longer offered — retired, or no price anywhere' : undefined}
                className={cn(
                  'inline-flex h-[22px] items-center gap-1 rounded-full border pl-2.5 pr-1 text-xs font-semibold',
                  orphan
                    ? 'border-notice-warning-line-strong bg-notice-warning text-notice-warning-text'
                    : 'border-primary/25 bg-accent-tint text-primary',
                )}
              >
                <span className="min-w-0 max-w-[180px] truncate">
                  {nameOf(id)}
                  {orphan && ' · no longer offered'}
                </span>
                {/* Outside the truncated name, so a long name cannot hide it. */}
                {price !== null && (
                  <span className="shrink-0 whitespace-nowrap font-medium tabular-nums text-muted-foreground">
                    {` · ${money(price)}`}
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Remove ${nameOf(id)}`}
                  disabled={disabled}
                  onClick={() => toggle(id, false)}
                  /* The after: box widens the touch target on phones without
                     growing the 22px chip. */
                  className="relative grid size-4 shrink-0 place-items-center rounded-full opacity-70 transition-colors hover:bg-primary/20 hover:opacity-100 max-md:after:absolute max-md:after:-inset-2"
                >
                  <Icon name="x" size={11} />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
