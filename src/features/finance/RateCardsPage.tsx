/**
 * Finance → Rate Cards. A price book over one zone list, for one window of
 * dates, shared by any number of customers.
 *
 * A card is created with just a title and its dates; customers and the zone
 * list may follow. Customers are attached and detached from the panel, one at a
 * time, and a customer may hold only one active card for any date — the panel
 * says so before asking the server, and shows the server's own refusal if it
 * comes back anyway.
 *
 * The zone list stays changeable (and clearable) only while the card prices
 * nothing: every route priced inside it points into that list, so switching
 * the list later would leave the prices pointing at a map that no longer
 * exists. The API refuses it once the card prices anything, and this screen
 * greys the control out first.
 *
 * The Generic card is just a rate card, priced for every customer without a
 * matching card of their own. It has no customer list and cannot be deleted —
 * only deactivated.
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Icon, IconButton, Input, Modal, Select, Switch, Textarea } from '@/ui';
import { cn } from '@/lib/utils';
import { useToast } from '@/components/Toast';
import { api, type RateCardDto } from '@/lib/api';
import { businessTodayISO, zonedParts } from '@/domain/businessTime';
import { useAuth } from '@/state/AuthProvider';
import { CustomerPicker, type PickedCustomer } from '@/features/quotes/components/CustomerPicker';

// On phones the date column narrows and its two dates stack, so the name and
// customer keep enough room to be read at 360px.
const GRID = 'grid grid-cols-[1fr_1fr_96px] gap-2 sm:grid-cols-[1fr_1fr_170px]';

const RATE_CARDS_KEY = ['rateCards'] as const;

function reason(e: unknown): string {
  return e instanceof Error ? e.message : 'Unknown error';
}

const day = (iso: string) => iso.slice(0, 10);

/** "Acme, Bolt" — or a dash for a card nobody is on yet. */
function customerNames(card: RateCardDto): string {
  return card.clients.length > 0 ? card.clients.map((c) => c.name).join(', ') : '—';
}

/**
 * Another active card already carrying this customer over any of this card's
 * dates — the clash the server would answer with a 409. Dates are inclusive
 * `YYYY-MM-DD` strings, so they compare as text.
 *
 * Only an active card can clash (the server checks only then), so a customer
 * may be put on an inactive draft card beside their current one. The earliest
 * clash is named, as the server's message names it.
 */
function overlappingCard(
  cards: RateCardDto[],
  card: RateCardDto,
  clientId: string,
): RateCardDto | undefined {
  if (!card.active) return undefined;
  const from = day(card.validFrom);
  const to = day(card.validTo);
  return cards
    .filter(
      (o) =>
        o.id !== card.id &&
        o.active &&
        o.clients.some((c) => c.id === clientId) &&
        day(o.validFrom) <= to &&
        from <= day(o.validTo),
    )
    .sort((a, b) => a.validFrom.localeCompare(b.validFrom) || a.name.localeCompare(b.name))[0];
}

export function RateCardsPage() {
  const { flash } = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [draft, setDraft] = useState({
    name: '',
    clientId: '',
    zoneListId: '',
    validFrom: businessTodayISO(),
    validTo: `${zonedParts(new Date()).year + 1}-12-31`,
  });

  const cards = useQuery({
    queryKey: RATE_CARDS_KEY,
    queryFn: () => api.listRateCards({ includeInactive: true }),
  });
  const clients = useQuery({ queryKey: ['clients'], queryFn: () => api.listClients() });
  const zoneLists = useQuery({ queryKey: ['zoneLists'], queryFn: () => api.listZoneLists() });

  const rows = cards.data ?? [];
  const selected = rows.find((c) => c.id === selectedId) ?? null;

  const done = () => qc.invalidateQueries({ queryKey: RATE_CARDS_KEY });

  const create = useMutation({
    mutationFn: () =>
      api.createRateCard({
        name: draft.name.trim(),
        validFrom: draft.validFrom,
        validTo: draft.validTo,
        // Both optional: a card can be made first and filled in from its panel.
        ...(draft.clientId ? { clientIds: [draft.clientId] } : {}),
        ...(draft.zoneListId ? { zoneListId: draft.zoneListId } : {}),
      }),
    onSuccess: (card) => {
      setSelectedId(card.id);
      setCreating(false);
      setCreateError(null);
      flash(`${card.name} created`);
      void done();
    },
    // A customer who already has an active card for these dates comes back as a
    // readable 409; it stays in the window beside the fields it is about.
    onError: (e) => setCreateError(reason(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api.deleteRateCard(id),
    onSuccess: () => {
      setSelectedId(null);
      flash('Rate card deleted');
      void done();
    },
    onError: (e) => flash(`Could not delete: ${reason(e)}`),
  });

  const datesValid = Boolean(draft.validFrom && draft.validTo && draft.validFrom <= draft.validTo);
  const datesReversed = Boolean(draft.validFrom && draft.validTo && draft.validFrom > draft.validTo);
  const readyToCreate = Boolean(draft.name.trim()) && datesValid;

  const closeCreate = () => {
    setCreating(false);
    setCreateError(null);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">
          Rate Cards
        </h1>
        <span className="min-w-0 font-mono text-[11px] text-muted-foreground">
          customer rates used against your consignments
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-4">
        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
          {rows.length} rate cards
        </span>
        <Button
          variant="primary"
          size="sm"
          leadingIcon={<Icon name="plus" size={15} />}
          onClick={() => {
            setCreateError(null);
            setCreating(true);
          }}
        >
          New rate card
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3 sm:p-4 lg:flex-row">
        <div className="min-w-0 flex-1">
          <div className="overflow-hidden rounded-xl border bg-card">
            <div
              className={cn(
                GRID,
                'border-b bg-table-strip px-3 py-2.5 sm:px-4 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground',
              )}
            >
              <span>Rate name</span>
              <span>Customer</span>
              <span className="text-right">Effective</span>
            </div>

            {cards.isPending ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">Loading…</p>
            ) : rows.length === 0 ? (
              <p className="px-4 py-10 text-center text-sm text-muted-foreground">
                No rate cards yet.
              </p>
            ) : (
              rows.map((c) => {
                const isSel = c.id === selectedId;
                return (
                  <div
                    key={c.id}
                    className={cn(
                      GRID,
                      'relative items-center border-b border-l-2 border-border/60 px-3 py-2.5 transition-colors last:border-b-0 sm:px-4',
                      isSel ? 'border-l-primary bg-accent' : 'border-l-transparent hover:bg-muted',
                    )}
                  >
                    <button
                      type="button"
                      aria-label={`Select ${c.name}`}
                      onClick={() => setSelectedId(c.id)}
                      onDoubleClick={() => navigate(`/finance/rate-cards/${c.id}`)}
                      className="absolute inset-0 z-0 outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    />
                    <span
                      className={cn(
                        'pointer-events-none z-10 truncate text-sm',
                        c.active
                          ? 'font-medium text-foreground'
                          : 'text-muted-foreground line-through',
                        isSel && 'text-primary',
                      )}
                    >
                      {c.name}
                    </span>
                    {c.isGeneric ? (
                      <span className="pointer-events-none z-10 flex min-w-0 items-center gap-1.5 text-sm text-muted-foreground">
                        <span className="min-w-0 truncate">All customers without a matching card</span>
                        <Badge tone="info">Generic</Badge>
                      </span>
                    ) : (
                      <span className="pointer-events-none z-10 truncate text-sm text-muted-foreground">
                        {customerNames(c)}
                      </span>
                    )}
                    <span className="pointer-events-none z-10 text-right font-mono text-[11px] text-muted-foreground">
                      {day(c.validFrom)} → {day(c.validTo)}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <aside className="w-full shrink-0 lg:w-[384px]">
          <div className="flex min-h-[440px] flex-col overflow-hidden rounded-xl border bg-card shadow-[var(--elevation-1)] lg:sticky lg:top-0 lg:h-[calc(100dvh-180px)]">
            <RateCardPanel
              key={selected?.id ?? 'empty'}
              card={selected}
              cards={rows}
              busy={remove.isPending}
              onOpen={() => selected && navigate(`/finance/rate-cards/${selected.id}`)}
              onTest={() => selected && navigate(`/finance/rate-cards/${selected.id}/test`)}
              onSaved={() => {
                flash('Rate card saved');
                void done();
              }}
              onDelete={() => selected && remove.mutate(selected.id)}
            />
          </div>
        </aside>
      </div>

      <Modal
        open={creating}
        onClose={closeCreate}
        title="New rate card"
        width={440}
        footer={
          <>
            <Button variant="utility" size="sm" onClick={closeCreate}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => create.mutate()}
              disabled={!readyToCreate || create.isPending}
            >
              Create
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">
              Title<span className="text-primary"> *</span>
            </span>
            <Input
              autoFocus
              placeholder="e.g. Apple Express"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Customer (optional)</span>
            <Select
              placeholder="No customer"
              options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
              value={draft.clientId}
              onChange={(e) => setDraft({ ...draft, clientId: e.target.value })}
            />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Zone listing (optional)</span>
            <Select
              placeholder="No zone list yet"
              options={(zoneLists.data ?? []).map((z) => ({ value: z.id, label: z.name }))}
              value={draft.zoneListId}
              onChange={(e) => setDraft({ ...draft, zoneListId: e.target.value })}
            />
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Effective<span className="text-primary"> *</span>
              </span>
              <Input
                type="date"
                value={draft.validFrom}
                onChange={(e) => setDraft({ ...draft, validFrom: e.target.value })}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">
                Expires<span className="text-primary"> *</span>
              </span>
              <Input
                type="date"
                value={draft.validTo}
                onChange={(e) => setDraft({ ...draft, validTo: e.target.value })}
              />
            </label>
          </div>

          {datesReversed && (
            <p className="text-xs text-destructive">Expires must be on or after Effective.</p>
          )}

          <p className="text-xs text-muted-foreground">
            Only a title and dates are needed. Customers can be added from the card afterwards, and
            a customer can hold only one active card for any date. Pick a zone list before pricing
            routes — it is fixed once routes are priced.
          </p>

          {createError && (
            <p role="alert" className="text-sm text-destructive">
              {createError}
            </p>
          )}
        </div>
      </Modal>
    </div>
  );
}

interface RateCardPanelProps {
  card: RateCardDto | null;
  /** Every card on the page, for the overlap check before attaching a customer. */
  cards: RateCardDto[];
  busy: boolean;
  onOpen: () => void;
  onTest: () => void;
  onSaved: () => void;
  onDelete: () => void;
}

function RateCardPanel({ card, cards, busy, onOpen, onTest, onSaved, onDelete }: RateCardPanelProps) {
  const { flash } = useToast();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  const qc = useQueryClient();
  const [name, setName] = useState(card?.name ?? '');
  const [memo, setMemo] = useState(card?.memo ?? '');
  const [active, setActive] = useState(card?.active ?? true);
  const [validFrom, setValidFrom] = useState(card ? day(card.validFrom) : '');
  const [validTo, setValidTo] = useState(card ? day(card.validTo) : '');
  const [zoneListId, setZoneListId] = useState(card?.zoneList?.id ?? '');
  const [levyPct, setLevyPct] = useState(String(card?.levyPct ?? 0));
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  /** Why the last add or remove did not happen — shown under the list, not only as a toast. */
  const [customerError, setCustomerError] = useState<string | null>(null);

  // Same query key as the page above, so this costs no extra request.
  const zoneLists = useQuery({ queryKey: ['zoneLists'], queryFn: () => api.listZoneLists() });

  const save = useMutation({
    mutationFn: () =>
      api.updateRateCard(card?.id ?? '', {
        name: name.trim(),
        memo: memo.trim() || null,
        active,
        validFrom,
        validTo,
        zoneListId: zoneListId || null,
        levyPct: Number(levyPct) || 0,
      }),
    onSuccess: onSaved,
    onError: (e) => flash(reason(e)),
  });

  /** The server answers with the whole card: show it at once, then refetch the list. */
  const applyCard = (updated: RateCardDto) => {
    qc.setQueryData<RateCardDto[]>(RATE_CARDS_KEY, (old) =>
      old?.map((c) => (c.id === updated.id ? { ...c, ...updated } : c)),
    );
    void qc.invalidateQueries({ queryKey: RATE_CARDS_KEY });
  };

  const addClient = useMutation({
    mutationFn: (c: PickedCustomer) => api.addRateCardClient(card?.id ?? '', c.id),
    onSuccess: (updated, c) => {
      setCustomerError(null);
      applyCard(updated);
      flash(`${c.name} added to ${updated.name}`);
    },
    // A 409 (overlapping card) or 400 says exactly what is wrong; keep it in view.
    onError: (e) => setCustomerError(reason(e)),
  });

  const removeClient = useMutation({
    mutationFn: (c: { id: string; name: string }) => api.removeRateCardClient(card?.id ?? '', c.id),
    onSuccess: (updated, c) => {
      setCustomerError(null);
      applyCard(updated);
      flash(`${c.name} removed from ${updated.name}`);
    },
    onError: (e) => setCustomerError(reason(e)),
  });

  const customersBusy = addClient.isPending || removeClient.isPending;

  if (!card) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
        <span className="grid size-11 place-items-center rounded-full bg-muted text-muted-foreground">
          <Icon name="chart" size={20} />
        </span>
        <p className="text-sm text-muted-foreground">
          Select a rate card to edit it, or add a new one.
        </p>
      </div>
    );
  }

  const pickCustomer = (c: PickedCustomer) => {
    if (customersBusy) return;
    setCustomerError(null);
    if (card.clients.some((x) => x.id === c.id)) {
      setCustomerError(`${c.name} is already on this rate card.`);
      return;
    }
    // Said here, before the server is asked, so the operator sees which card is in the way.
    const clash = overlappingCard(cards, card, c.id);
    if (clash) {
      setCustomerError(
        `${c.name} already has an active rate card for these dates: ${clash.name} (${day(clash.validFrom)} – ${day(clash.validTo)}).`,
      );
      return;
    }
    addClient.mutate(c);
  };

  /*
   * Every stored route points into the old list, so the backend refuses the swap
   * once anything is priced. Greying the box out says that before the 409 does.
   */
  const locked = card.rateCount > 0;

  const zoneOptions = (zoneLists.data ?? []).map((z) => ({ value: z.id, label: z.name }));
  // A card may sit on a retired list, which the dropdown above does not list.
  // Keep it as an option so saving the card cannot quietly drop it.
  if (card.zoneList && !zoneOptions.some((o) => o.value === card.zoneList?.id)) {
    zoneOptions.unshift({ value: card.zoneList.id, label: card.zoneList.name });
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2.5 border-b bg-accent px-4 py-3">
        <span className="rounded-md bg-primary px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary-foreground">
          Card
        </span>
        <h2 className="min-w-0 flex-1 truncate font-display text-[15px] font-bold tracking-tight text-foreground">
          {name.trim() || 'Untitled card'}
        </h2>
        {card.isGeneric && <Badge tone="info">Generic</Badge>}
        <span
          className={cn(
            'font-mono text-[10px] uppercase tracking-wide',
            active ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          {active ? 'Enabled' : 'Disabled'}
        </span>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-4">
        <div className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Title</span>
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </label>

          {card.isGeneric ? (
            <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5">
              <p className="font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
                Customers
              </p>
              <p className="text-sm text-foreground">
                Applies to every customer without a matching rate card.
              </p>
            </div>
          ) : (
            <section className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 px-3 py-2.5">
              <h3 className="font-mono text-[10px] font-normal uppercase tracking-wide text-muted-foreground">
                Customers assigned to rate card
              </h3>

              {card.clients.length === 0 ? (
                <p className="text-sm text-muted-foreground">No customers yet.</p>
              ) : (
                <ul className="flex flex-col divide-y divide-border/60">
                  {card.clients.map((c) => (
                    <li key={c.id} className="flex min-h-8 items-center gap-2 py-1">
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">{c.name}</span>
                      {c.code && (
                        <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                          {c.code}
                        </span>
                      )}
                      {isAdmin && (
                        <IconButton
                          size="sm"
                          aria-label={`Remove ${c.name}`}
                          title={`Remove ${c.name}`}
                          disabled={customersBusy}
                          onClick={() => {
                            setCustomerError(null);
                            removeClient.mutate(c);
                          }}
                        >
                          <Icon name="x" size={14} />
                        </IconButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {isAdmin && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-muted-foreground">Add a customer</span>
                  <CustomerPicker value={null} onChange={pickCustomer} allowCreate={false} />
                </div>
              )}

              {customerError && (
                <p role="alert" className="text-xs text-destructive">
                  {customerError}
                </p>
              )}
            </section>
          )}

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Zone listing</span>
            <Select
              placeholder="No zone list"
              options={zoneOptions}
              value={zoneListId}
              disabled={locked}
              onChange={(e) => setZoneListId(e.target.value)}
            />
            <span className="text-xs text-muted-foreground">
              {locked
                ? 'Clear the priced routes before moving this card to another zone listing.'
                : zoneListId
                  ? 'The zones this card prices between.'
                  : 'Choose a zone list before pricing routes.'}
            </span>
          </label>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">Effective</span>
              <Input
                type="date"
                value={validFrom}
                onChange={(e) => setValidFrom(e.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">Expires</span>
              <Input type="date" value={validTo} onChange={(e) => setValidTo(e.target.value)} />
            </label>
          </div>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Levy %</span>
            <Input
              type="number"
              min="0"
              max="100"
              step="0.01"
              value={levyPct}
              onChange={(e) => setLevyPct(e.target.value)}
            />
            <span className="text-xs text-muted-foreground">
              Charged on the base price only &mdash; base rate, distance and waiting. Additional
              services are never levied.
            </span>
          </label>

          <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3 py-2.5">
            <span className="flex flex-col">
              <span className="text-sm font-medium text-foreground">Enable rate</span>
              <span className="text-xs text-muted-foreground">
                A disabled card is ignored and stops blocking overlapping dates.
              </span>
            </span>
            <Switch checked={active} onChange={(e) => setActive(e.target.checked)} />
          </label>

          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Memo</span>
            <Textarea value={memo} onChange={(e) => setMemo(e.target.value)} />
          </label>

          <div className="rounded-md border border-border bg-muted/40 px-3 py-2.5">
            <p className="font-mono text-[11px] text-muted-foreground">
              {card.rateCount} priced routes
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button
                variant="utility"
                size="sm"
                leadingIcon={<Icon name="chart" size={14} />}
                onClick={onOpen}
              >
                Edit rates
              </Button>
              {/* A dry run of this card. Stores nothing, so it needs no guard. */}
              <Button variant="ghost" size="sm" onClick={onTest}>
                Test price
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t bg-muted/40 px-3 py-3 sm:px-4">
        {/* The Generic card is never deleted, only deactivated with the switch above. */}
        {!card.isGeneric &&
          (confirmingDelete ? (
            <>
              <span className="text-xs text-muted-foreground">Delete this card?</span>
              <Button variant="ghost" size="sm" onClick={() => setConfirmingDelete(false)}>
                Keep
              </Button>
              <Button variant="danger" size="sm" disabled={busy} onClick={onDelete}>
                Delete
              </Button>
            </>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              leadingIcon={<Icon name="trash" size={14} />}
              onClick={() => setConfirmingDelete(true)}
            >
              Delete
            </Button>
          ))}
        <div className="flex-1" />
        <Button
          variant="primary"
          size="sm"
          onClick={() => save.mutate()}
          disabled={!name.trim() || save.isPending}
        >
          Update
        </Button>
      </div>
    </div>
  );
}
