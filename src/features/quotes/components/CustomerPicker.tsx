/*
 * Who the job is for — the one customer control, shared by Quick quote, the
 * new-consignment form and the edit window.
 *
 * Every order and every quote belongs to a real customer: there is no walk-in.
 * A customer who is not on file yet is added here, in place, with
 * "+ New customer" and selected straight away, so the company keeps a record
 * of everyone it deals with.
 *
 * A dropdown, like Service level and Additional services beside it, so the
 * form stays one line tall however many customers there are. Opened, it has a
 * search box over a scrolling list:
 *
 * With fewer than two characters typed the list is the active customers from
 * the reference data the console already holds (alphabetical, first 50), so the
 * regular accounts stay one click away; one character narrows them to names or
 * codes starting with it, so Enter never picks a row that does not match what
 * was typed. From two characters it searches the
 * server instead, which takes a phone (any formatting), a name or a code in one
 * box — a phone caller is usually found by the number they are calling from.
 * "+ New customer" is always the last entry; it closes the list and opens a
 * short form under the field, prefilled with the phone (or the name) from the
 * search, so the operator has already searched before creating anyone. The
 * server refuses a duplicate phone or name with a 409 whose message says who it
 * belongs to.
 *
 * `allowCreate={false}` drops "+ New customer" for screens that only attach an
 * existing customer (the rate-card panel); nothing else about the list changes.
 */
import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Icon, Input } from '@/ui';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { ApiError, api } from '@/lib/api';
import { useToast } from '@/components/Toast';
import { REFERENCE_KEY, useClients } from '@/store/TasksProvider';
import { CLIENTS_KEY } from '@/store/ClientsProvider';

export interface PickedCustomer {
  id: string;
  name: string;
  /** Absent only on a value rebuilt before the reference list has the customer. */
  code?: string | null;
  /** A preselected value (an order, a saved quote) usually has no phone. */
  phone?: string | null;
}

export interface CustomerPickerProps {
  value: PickedCustomer | null;
  onChange(c: PickedCustomer): void;
  /** Marks the control as failing its required check. */
  invalid?: boolean;
  /** Read-only: shows the customer with no way to change it. */
  disabled?: boolean;
  /**
   * Offers "+ New customer" at the foot of the list (the default). Off where an
   * existing customer is being attached to something rather than chosen for a
   * job — a rate card — so nobody is created by accident from an admin screen.
   */
  allowCreate?: boolean;
}

const SEARCH_DEBOUNCE_MS = 250;
/** The server's own minimum and maximum for `q`. */
const MIN_QUERY = 2;
const MAX_QUERY = 80;
/** How many customers the list shows before anything is searched. */
const BROWSE_LIMIT = 50;
/** A query with this many digits is a phone number, not a name. */
const PHONE_PREFILL_DIGITS = 7;

const digitsOf = (s: string): string => s.replace(/\D/g, '');

/** The server's message; for a 400, the first field message when there is one. */
function errorText(e: unknown): string {
  if (e instanceof ApiError) {
    const fe = (e.details as { fieldErrors?: Record<string, string[] | undefined> } | undefined)?.fieldErrors;
    const first = fe ? Object.values(fe).flat().find((m): m is string => !!m) : undefined;
    return first ?? e.message;
  }
  return e instanceof Error ? e.message : 'Could not add the customer.';
}

/** " (CODE) · phone" — everything after the name, leaving out what the value does not carry. */
function customerDetail(c: PickedCustomer): string {
  return `${c.code ? ` (${c.code})` : ''}${c.phone ? ` · ${c.phone}` : ''}`;
}

/** "Name (CODE) · phone", leaving out whatever the value does not carry. */
export function customerLabel(c: PickedCustomer): string {
  return `${c.name}${customerDetail(c)}`;
}

/** One customer row of the open list. */
interface Row {
  customer: PickedCustomer;
  /** The server found them by their phone number rather than their name or code. */
  phoneMatch: boolean;
}

interface NewCustomerDraft {
  name: string;
  phone: string;
}

export function CustomerPicker({
  value,
  onChange,
  invalid = false,
  disabled = false,
  allowCreate = true,
}: CustomerPickerProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  /** The highlighted entry: a customer row, or `rows.length` for "+ New customer". */
  const [active, setActive] = useState(0);
  const [adding, setAdding] = useState<NewCustomerDraft | null>(null);
  /** Bumped to send the focus back into an already open new-customer form. */
  const [formFocus, setFormFocus] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  /** Set when the list closes into the new-customer form, which takes the focus itself. */
  const keepFocus = useRef(false);
  const reference = useClients();
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (i: number) => `${baseId}-option-${i}`;

  const term = q.trim().slice(0, MAX_QUERY);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(term), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [term]);

  // Locking the control also closes the list or a half-filled new customer.
  useEffect(() => {
    if (disabled) {
      setOpen(false);
      setAdding(null);
    }
  }, [disabled]);

  const searching = term.length >= MIN_QUERY;
  /** False while the box holds keystrokes the search has not caught up with. */
  const settled = debounced === term;
  const search = useQuery({
    queryKey: ['client-search', debounced],
    queryFn: () => api.searchClients(debounced),
    enabled: open && !disabled && debounced.length >= MIN_QUERY,
    staleTime: 30_000,
  });

  /**
   * Before a search: the active customers already in the reference cache —
   * narrowed by name or code once one character is typed, so the highlighted
   * first row (what Enter picks) always matches what was typed.
   */
  const prefix = searching ? '' : term.toLowerCase();
  const browse = useMemo(
    () =>
      reference
        .filter((c) => !prefix || c.name.toLowerCase().startsWith(prefix) || c.code.toLowerCase().startsWith(prefix))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
        .slice(0, BROWSE_LIMIT),
    [reference, prefix],
  );

  const loading = searching && (!settled || search.isPending);
  const rows: Row[] = !searching
    ? browse.map((c) => ({ customer: { id: c.id, name: c.name, code: c.code, phone: null }, phoneMatch: false }))
    : settled && search.isSuccess
      ? search.data.map((c) => ({
          customer: { id: c.id, name: c.name, code: c.code, phone: c.phone },
          phoneMatch: c.matchedBy === 'PHONE',
        }))
      : [];
  /** The customers, then "+ New customer" — always last, and there unless `allowCreate` is off. */
  const count = rows.length + (allowCreate ? 1 : 0);
  const current = Math.max(0, Math.min(active, count - 1));
  const newIndex = rows.length;

  /** What the list says above its rows, if anything. */
  const notes: { text: string; danger?: boolean }[] = [];
  if (!searching) {
    notes.push({ text: 'Type to search' });
    if (browse.length === 0) notes.push({ text: prefix ? 'No customer found.' : 'No customers yet.' });
  } else if (loading) {
    notes.push({ text: 'Searching…' });
  } else if (search.isError) {
    notes.push({ text: errorText(search.error), danger: true });
  } else if (rows.length === 0) {
    notes.push({ text: 'No customer found.' });
  }

  const close = () => {
    setOpen(false);
    setQ('');
    setDebounced('');
    setActive(0);
  };

  const pick = (c: PickedCustomer) => {
    onChange(c);
    setAdding(null);
    close();
  };

  const startNew = () => {
    if (adding) {
      // A form is already open: keep what has been typed into it and go back to it.
      setFormFocus((n) => n + 1);
    } else {
      const text = q.trim();
      setAdding(digitsOf(text).length >= PHONE_PREFILL_DIGITS ? { name: '', phone: text } : { name: text, phone: '' });
    }
    keepFocus.current = true;
    close();
  };

  const choose = (i: number) => {
    const row = rows[i];
    if (row) pick(row.customer);
    else if (allowCreate) startNew();
  };

  const highlight = (i: number) => {
    setActive(i);
    // Only when the keyboard moves it: scrolling on open, before the panel is
    // placed, could scroll the page underneath instead.
    document.getElementById(optionId(i))?.scrollIntoView?.({ block: 'nearest' });
  };

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      // Only an empty list with "+ New customer" switched off has nothing to move to.
      if (count > 0) highlight((current + 1) % count);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (count > 0) highlight((current - 1 + count) % count);
    } else if (e.key === 'Enter') {
      // Never let it reach whatever form or dialog hosts the picker.
      e.preventDefault();
      e.stopPropagation();
      // Mid-search the list belongs to an older query (or is empty): an Enter
      // now would pick from rows the operator has not seen yet.
      if (!loading) choose(current);
    }
    // Escape is the popover's own: it closes the list and nothing beneath it.
  };

  const shown = value ? customerLabel(value) : disabled ? 'No customer' : 'Pick a customer…';

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {/*
        The Radix popover, not the one in @/ui, for the reason given in
        ClientServicesField: this lives inside Radix modals (the order windows,
        Quick quote), which make anything portalled outside them unclickable —
        Radix layers know about each other. `modal` so the list scrolls with the
        mouse wheel despite the dialog's scroll lock.
      */}
      <Popover
        modal
        open={open && !disabled}
        onOpenChange={(o) => {
          if (!o) close();
          else if (!disabled) setOpen(true);
        }}
      >
        <PopoverTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            disabled={disabled}
            aria-haspopup="listbox"
            aria-label={`Customer: ${shown}`}
            aria-invalid={invalid || undefined}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' && !open && !disabled) {
                e.preventDefault();
                setOpen(true);
              }
            }}
            className={cn(
              'flex h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-field-fill px-3 text-left text-sm text-foreground shadow-xs outline-none transition-colors',
              'focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
              open && 'border-ring ring-[3px] ring-ring/50',
              invalid && 'border-destructive focus-visible:border-destructive',
              // Read-only, not faded: a locked order's customer must stay legible.
              disabled && 'cursor-not-allowed bg-muted/40',
            )}
          >
            <span className="min-w-0 truncate" data-testid="picked-customer">
              {value ? (
                <>
                  {value.name}
                  <span className="text-muted-foreground">{customerDetail(value)}</span>
                </>
              ) : (
                <span className="text-muted-foreground">{shown}</span>
              )}
            </span>
            {!disabled && (
              <Icon
                name="chevronRight"
                size={15}
                className={cn(
                  'shrink-0 text-muted-foreground transition-transform',
                  open ? '-rotate-90' : 'rotate-90',
                )}
              />
            )}
          </button>
        </PopoverTrigger>

        {/* Min width capped at the viewport so a 360px phone narrows the panel
            rather than letting it run off the screen. */}
        <PopoverContent
          align="start"
          collisionPadding={8}
          onCloseAutoFocus={(e) => {
            if (keepFocus.current) {
              keepFocus.current = false;
              e.preventDefault();
            }
          }}
          // Focus stays in the search box, as in any combobox: a press on a row,
          // a note or the padding would otherwise move it to the panel, where
          // typing, the arrows and Enter's loading guard no longer reach.
          // Clicks still fire.
          onMouseDown={(e) => {
            if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
          }}
          className="w-(--radix-popover-trigger-width) min-w-[min(340px,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] gap-0 p-0"
        >
          <div className="border-b border-border p-2">
            <Input
              autoFocus
              icon={<Icon name="search" size={15} />}
              placeholder="Search by phone, name or code"
              aria-label="Search customers"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={count > 0 ? optionId(current) : undefined}
              autoComplete="off"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
            />
          </div>

          <div aria-live="polite" className={cn(notes.length > 0 && 'border-b border-border px-3 py-1.5')}>
            {notes.map((n) => (
              <p key={n.text} className={cn('text-xs', n.danger ? 'text-destructive' : 'text-muted-foreground')}>
                {n.text}
              </p>
            ))}
          </div>

          <div role="listbox" id={listId} aria-label="Customers" className="flex flex-col">
            {/* About eight rows, then it scrolls. */}
            {rows.length > 0 && (
              <div className="max-h-[40dvh] overflow-y-auto overscroll-contain sm:max-h-72">
                {rows.map((r, i) => (
                  <Option
                    key={r.customer.id}
                    id={optionId(i)}
                    active={i === current}
                    picked={value?.id === r.customer.id}
                    onChoose={() => pick(r.customer)}
                    onHover={() => setActive(i)}
                  >
                    <span className="min-w-0 truncate font-medium">{r.customer.name}</span>
                    {r.customer.code && <Badge>{r.customer.code}</Badge>}
                    {r.customer.phone && (
                      <span className="shrink-0 text-xs text-muted-foreground">{r.customer.phone}</span>
                    )}
                    {r.phoneMatch && <Badge tone="info">phone match</Badge>}
                  </Option>
                ))}
              </div>
            )}
            {allowCreate && (
              <div className={cn(rows.length > 0 && 'border-t border-border')}>
                <Option
                  id={optionId(newIndex)}
                  active={current === newIndex}
                  onChoose={startNew}
                  onHover={() => setActive(newIndex)}
                >
                  <span className="font-medium text-primary">+ New customer</span>
                </Option>
              </div>
            )}
          </div>
        </PopoverContent>
      </Popover>

      {adding && (
        <NewCustomerForm
          initial={adding}
          focusRequest={formFocus}
          onCancel={() => {
            setAdding(null);
            triggerRef.current?.focus();
          }}
          onCreated={(c) => {
            pick(c);
            triggerRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function Option({
  id,
  active,
  picked = false,
  onChoose,
  onHover,
  children,
}: {
  id: string;
  active: boolean;
  picked?: boolean;
  onChoose: () => void;
  onHover: () => void;
  children: ReactNode;
}) {
  return (
    // Focus stays in the search box (aria-activedescendant), so rows are
    // clickable but never tab stops.
    <button
      type="button"
      role="option"
      id={id}
      tabIndex={-1}
      aria-selected={active}
      onClick={onChoose}
      onMouseMove={() => {
        if (!active) onHover();
      }}
      className={cn(
        'flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors md:py-1.5',
        active && 'bg-muted',
      )}
    >
      {children}
      {picked && <Icon name="check" size={14} className="ml-auto shrink-0 text-primary" />}
    </button>
  );
}

/* ------------------------------------------------------------ quick-create */

function NewCustomerForm({
  initial,
  focusRequest,
  onCancel,
  onCreated,
}: {
  initial: NewCustomerDraft;
  /** Changes when "+ New customer" is chosen again with this form already open. */
  focusRequest: number;
  onCancel: () => void;
  onCreated: (c: PickedCustomer) => void;
}) {
  const qc = useQueryClient();
  const { flash } = useToast();
  const [name, setName] = useState(initial.name);
  const [phone, setPhone] = useState(initial.phone);
  const [email, setEmail] = useState('');
  const [company, setCompany] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameId = useId();
  const phoneId = useId();
  /** False once the form is gone: a create still in flight must not pick over what was chosen since. */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /*
   * Straight to the box still to fill — on mount, and again each time
   * "+ New customer" brings the operator back to this form. An effect rather
   * than `autoFocus`: the form mounts in the same commit the list closes in,
   * and autoFocus would run while the list's focus trap is still listening and
   * be pulled back into it. Reads the boxes rather than state so typing does
   * not re-run it.
   */
  useEffect(() => {
    const nameBox = document.getElementById(nameId) as HTMLInputElement | null;
    const phoneBox = document.getElementById(phoneId) as HTMLInputElement | null;
    (nameBox?.value.trim() && !phoneBox?.value.trim() ? phoneBox : nameBox)?.focus();
  }, [focusRequest, nameId, phoneId]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // Never let the submit reach whatever form or dialog hosts the picker.
    e.stopPropagation();
    if (busy || !name.trim() || !phone.trim()) return;
    if (digitsOf(phone).length < PHONE_PREFILL_DIGITS) {
      setError('Enter a phone number with at least 7 digits');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const c = await api.quickCreateClient({
        name: name.trim(),
        phone: phone.trim(),
        email: email.trim() || null,
        company: company.trim() || null,
      });
      // The customer exists on the server whatever happened here meanwhile.
      void qc.invalidateQueries({ queryKey: REFERENCE_KEY });
      void qc.invalidateQueries({ queryKey: CLIENTS_KEY });
      void qc.invalidateQueries({ queryKey: ['client-search'] });
      flash(`Customer "${c.name}" added (${c.code}).`);
      // Gone means the operator picked someone else from the list while this
      // was in flight: that choice stands.
      if (alive.current) onCreated({ id: c.id, name: c.name, code: c.code, phone: c.phone });
    } catch (err) {
      if (!alive.current) return;
      // The form stays filled so the operator can fix one field and retry.
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <form className="flex flex-col gap-2 rounded-md border p-3" onSubmit={submit} aria-label="New customer">
      <FormRow label="Name" required>
        <Input id={nameId} aria-label="Name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </FormRow>
      <FormRow label="Phone" required>
        <Input
          id={phoneId}
          aria-label="Phone"
          type="tel"
          value={phone}
          maxLength={40}
          onChange={(e) => setPhone(e.target.value)}
        />
      </FormRow>
      <FormRow label="Email">
        <Input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </FormRow>
      <FormRow label="Company">
        <Input aria-label="Company" value={company} maxLength={120} onChange={(e) => setCompany(e.target.value)} />
      </FormRow>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !name.trim() || !phone.trim()}>
          {busy ? 'Adding…' : 'Add customer'}
        </Button>
      </div>
    </form>
  );
}

function FormRow({ label, required, children }: { label: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs font-medium text-muted-foreground">
        {label}
        {required && (
          <span aria-hidden className="ml-0.5 text-destructive">
            *
          </span>
        )}
      </span>
      {children}
    </div>
  );
}
