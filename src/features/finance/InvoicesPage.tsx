import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Checkbox, Icon, Input, Modal, Select } from '@/ui';
import { cn } from '@/lib/utils';
import { PHONE_QUERY, useMediaQuery } from '@/lib/useMediaQuery';
import { useToast } from '@/components/Toast';
import { api, type InvoiceCandidateDto, type InvoiceStatusDto } from '@/lib/api';
import { businessDate } from '@/domain/businessTime';
import { RANGES, rangeFor, type RangeKey } from './dateRanges';
import { useJobPricing, type JobPricing } from './hooks/useJobPricing';
import { WaitBreakdown, combinedWait } from './components/WaitBreakdown';
import { invoiceCounts } from './components/invoice-shifts/shiftMoney';

/*
 * Every customer invoice, and the button that makes one.
 *
 * Creation lists a customer's delivered, uninvoiced jobs for a date range at
 * once and prices only the ones the operator ticks: every price is a paid
 * routing lookup, so pricing the whole list up front was slow and costly. A
 * ticked job that cannot be priced is unticked and shown with the reason rather
 * than dropped — a job missing from a billing run is how revenue goes astray,
 * and one listed with its reason gets fixed.
 */

const GRID =
  'grid min-w-[960px] grid-cols-[96px_96px_1fr_92px_92px_92px_92px_104px_110px] gap-2 items-center';

const money = (n: number) => `$${n.toFixed(2)}`;
const day = (iso: string) => iso.slice(0, 10);

const STATUS_TONE: Record<InvoiceStatusDto, string> = {
  OPEN: 'bg-tag-attention text-tag-attention-text',
  CLOSED: 'bg-tag-closed text-tag-closed-text',
  APPROVED: 'bg-tag-approved text-tag-approved-text',
};

const STATUS_LABEL: Record<InvoiceStatusDto, string> = {
  OPEN: 'Open',
  CLOSED: 'Closed',
  APPROVED: 'Approved & Locked',
};

type InvoiceRow = Awaited<ReturnType<typeof api.listInvoices>>[number];

export function InvoicesPage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { flash } = useToast();
  // Below 768px the nine-column grid only works sideways, so each invoice
  // becomes a card instead. Same rows, same click, same destination.
  const phone = useMediaQuery(PHONE_QUERY);

  const [status, setStatus] = useState<'' | InvoiceStatusDto>('');
  const [clientId, setClientId] = useState('');
  const [search, setSearch] = useState('');
  const [making, setMaking] = useState(false);

  const invoices = useQuery({
    queryKey: ['invoices', clientId, status, search],
    queryFn: () =>
      api.listInvoices({
        ...(clientId ? { clientId } : {}),
        ...(status ? { status } : {}),
        ...(search ? { q: search } : {}),
      }),
  });

  const clients = useQuery({ queryKey: ['clients'], queryFn: () => api.listClients() });

  const rows = invoices.data ?? [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 px-3 pt-3 pb-2 sm:px-4 sm:pt-4">
        <h1 className="font-display text-[22px] font-bold tracking-tight text-foreground">
          Invoices
        </h1>
        <span className="font-mono text-[11px] text-muted-foreground">
          delivered jobs, priced and billed
        </span>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pb-3 pt-1 sm:px-4">
        <div className="flex w-full flex-wrap items-center gap-2 md:w-auto max-md:[&>*]:w-full">
          <Select
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            options={[
              { value: '', label: 'All customers' },
              ...(clients.data ?? []).map((c) => ({ value: c.id, label: c.name })),
            ]}
            style={{ width: phone ? '100%' : 200 }}
          />
          <Select
            value={status}
            onChange={(e) => setStatus(e.target.value as InvoiceStatusDto | '')}
            options={[
              { value: '', label: 'Any status' },
              { value: 'OPEN', label: 'Open' },
              { value: 'CLOSED', label: 'Closed' },
              { value: 'APPROVED', label: 'Approved & Locked' },
            ]}
            style={{ width: phone ? '100%' : 170 }}
          />
          <Input
            icon={<Icon name="search" size={14} />}
            placeholder="Invoice number, customer or bill-to"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: phone ? '100%' : 240 }}
          />
        </div>

        <Button
          variant="primary"
          size="sm"
          leadingIcon={<Icon name="plus" size={15} />}
          onClick={() => setMaking(true)}
        >
          New invoice
        </Button>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-3 pt-0 sm:p-4 sm:pt-0">
        <div
          className={phone ? 'flex flex-col gap-2' : 'overflow-x-auto rounded-xl border bg-card'}
        >
          {!phone && (
            <div
              className={cn(
                GRID,
                'border-b bg-table-strip px-4 py-2.5 font-mono text-[10px] uppercase tracking-[0.08em] text-muted-foreground',
              )}
            >
              <span>Number</span>
              <span>Date</span>
              <span>Customer</span>
              <span className="text-right">Base</span>
              <span className="text-right">Services</span>
              <span className="text-right">Levy</span>
              <span className="text-right">Tax</span>
              <span className="text-right">Grand total</span>
              <span>Status</span>
            </div>
          )}

          {invoices.isPending ? (
            <p
              className={cn(
                'px-4 py-6 text-[12px] text-muted-foreground',
                phone && 'rounded-xl border bg-card',
              )}
            >
              Loading…
            </p>
          ) : rows.length === 0 ? (
            <p
              className={cn(
                'px-4 py-6 text-[12px] text-muted-foreground',
                phone && 'rounded-xl border bg-card',
              )}
            >
              No invoices yet. Press <strong>New invoice</strong> to bill a customer's delivered
              jobs.
            </p>
          ) : phone ? (
            rows.map((inv) => (
              <InvoiceCard
                key={inv.id}
                inv={inv}
                onOpen={() => navigate(`/finance/invoices/${inv.id}`)}
              />
            ))
          ) : (
            rows.map((inv) => (
              <button
                key={inv.id}
                type="button"
                onClick={() => navigate(`/finance/invoices/${inv.id}`)}
                className={cn(
                  GRID,
                  'w-full border-b border-l-2 border-l-transparent px-4 py-2.5 text-left text-[12px] last:border-b-0 hover:bg-accent',
                )}
              >
                <span className="flex min-w-0 flex-wrap items-center gap-1">
                  <span className="font-mono font-medium text-foreground">{inv.number}</span>
                  <PriceChangeTag n={inv.priceChangeCount} />
                </span>
                <span className="font-mono text-muted-foreground">{day(inv.invoiceDate)}</span>
                <span className="min-w-0 truncate">
                  <span className="font-medium text-foreground">{inv.client.name}</span>{' '}
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {inv.client.code}
                  </span>
                  {inv.billToOverride && (
                    <span
                      className="ml-2 text-[11px] text-hint-warning-strong"
                      title="Billed to this name on this invoice only"
                    >
                      → {inv.billToOverride.name}
                    </span>
                  )}
                  <span className="ml-2 text-[10px] text-muted-foreground">
                    {invoiceCounts(inv.consignmentCount, inv.shiftCount)}
                    {inv.shiftCount > 0 && ` (${money(inv.shiftTotal)})`}
                  </span>
                </span>
                <span className="text-right font-mono">{money(inv.baseTotal)}</span>
                <span className="text-right font-mono">{money(inv.serviceTotal)}</span>
                <span className="text-right font-mono">{money(inv.levyTotal)}</span>
                <span className="text-right font-mono">{money(inv.taxTotal)}</span>
                <span className="text-right font-mono font-semibold text-foreground">
                  {money(inv.grandTotal)}
                </span>
                <span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10px] font-medium',
                      STATUS_TONE[inv.status],
                    )}
                  >
                    {STATUS_LABEL[inv.status]}
                  </span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      <NewInvoiceModal
        open={making}
        onClose={() => setMaking(false)}
        onCreated={(id) => {
          void qc.invalidateQueries({ queryKey: ['invoices'] });
          flash('Invoice created');
          navigate(`/finance/invoices/${id}`);
        }}
      />
    </div>
  );
}

/* ------------------------------------------------------- price change tag */

/**
 * Quoted prices on this invoice that differ from the rate card, with a reason.
 * Small on purpose: it says "look before approving", nothing more.
 */
function PriceChangeTag({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <Badge tone="warning" style={{ fontSize: 10, paddingInline: 4 }}>
      {n} price change{n === 1 ? '' : 's'}
    </Badge>
  );
}

/* ------------------------------------------------------------ phone card */

/** One invoice on a phone: who, when, where it stands and what it comes to. */
function InvoiceCard({ inv, onOpen }: { inv: InvoiceRow; onOpen: () => void }) {
  const parts = [
    ['Base', inv.baseTotal],
    ['Services', inv.serviceTotal],
    ['Levy', inv.levyTotal],
    ...(inv.shiftCount > 0 ? [['Shifts', inv.shiftTotal] as const] : []),
    ['Tax', inv.taxTotal],
  ] as const;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full flex-col gap-1.5 rounded-xl border bg-card px-3 py-2.5 text-left text-[12px] hover:bg-accent"
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-mono text-[13px] font-semibold text-foreground">
            {inv.number}
          </span>
          <PriceChangeTag n={inv.priceChangeCount} />
        </span>
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
            STATUS_TONE[inv.status],
          )}
        >
          {STATUS_LABEL[inv.status]}
        </span>
      </span>

      <span className="block w-full min-w-0">
        <span className="block truncate">
          <span className="font-medium text-foreground">{inv.client.name}</span>{' '}
          <span className="font-mono text-[10px] text-muted-foreground">{inv.client.code}</span>
        </span>
        {inv.billToOverride && (
          <span
            className="block truncate text-[11px] text-hint-warning-strong"
            title="Billed to this name on this invoice only"
          >
            → {inv.billToOverride.name}
          </span>
        )}
      </span>

      <span className="flex w-full items-end justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
          {day(inv.invoiceDate)} · {invoiceCounts(inv.consignmentCount, inv.shiftCount)}
        </span>
        <span className="shrink-0 font-mono text-[16px] font-semibold text-foreground">
          {money(inv.grandTotal)}
        </span>
      </span>

      <span className="grid w-full auto-cols-fr grid-flow-col gap-2 border-t pt-1.5 font-mono text-[10px] text-muted-foreground">
        {parts.map(([label, n]) => (
          <span key={label} className="flex min-w-0 flex-col">
            <span className="uppercase tracking-[0.08em]">{label}</span>
            <span className="truncate text-foreground">{money(n)}</span>
          </span>
        ))}
      </span>
    </button>
  );
}

/* ------------------------------------------------------------- creation */

function NewInvoiceModal({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { flash } = useToast();
  const qc = useQueryClient();
  // On phones the pickers stack and take the full width of the sheet.
  const phone = useMediaQuery(PHONE_QUERY);
  const [clientId, setClientId] = useState('');
  const [range, setRange] = useState<RangeKey>('last24');
  // Seeded from whole days, not from the 24-hour preset: these two feed
  // `<Input type="date">`, which cannot render an ISO timestamp.
  const [custom, setCustom] = useState(rangeFor('last30'));
  // Nothing is ticked by default: ticking a job is what spends a pricing lookup.
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  // "Last 24 hours" is a timestamp. Anchored to when the dialog opened (and to
  // each range pick) rather than to every render, because a query key that
  // moves on every render refetches forever. Null while closed, so a reopening
  // never reuses last time's list.
  const [openedAt, setOpenedAt] = useState<number | null>(null);

  const clients = useQuery({ queryKey: ['clients'], queryFn: () => api.listClients() });
  // Whose inbox this invoice will go to, shown as soon as the customer is picked.
  const pickedClient = (clients.data ?? []).find((c) => c.id === clientId) ?? null;

  const dates = useMemo(() => {
    void openedAt; // a dependency only: re-anchors the rolling window per open
    return range === 'custom' ? { from: custom.from, to: custom.to } : rangeFor(range);
  }, [range, custom.from, custom.to, openedAt]);

  const rangeError =
    range !== 'custom'
      ? null
      : !custom.from || !custom.to
        ? 'Pick both a start and an end date.'
        : custom.from > custom.to
          ? 'The start date must not be after the end date.'
          : null;

  // Listing is free; nothing here is priced. Keyed to this opening and never
  // fresh from cache, so each opening loads the list afresh instead of painting
  // last time's (possibly empty) one while the real one loads.
  const candidates = useQuery({
    queryKey: ['invoiceCandidates', clientId, dates.from, dates.to, openedAt],
    queryFn: () => api.invoiceCandidates({ clientId, from: dates.from, to: dates.to }),
    enabled: open && openedAt !== null && !!clientId && !rangeError,
    staleTime: 0,
    retry: 1,
  });

  const pricing = useJobPricing({ clientId, picked, setPicked, enabled: open });
  const { reset: resetPricing } = pricing;

  // Opening or closing starts from nothing ticked; opening also forgets every
  // price, because a rate card may have changed since.
  useEffect(() => {
    setPicked(new Set());
    if (!open) {
      setOpenedAt(null);
      return;
    }
    setOpenedAt(Date.now());
    resetPricing();
  }, [open, resetPricing]);

  const jobs = useMemo(() => candidates.data?.jobs ?? [], [candidates.data]);

  // A refetch can drop jobs (billed elsewhere meanwhile). Untick them, so the
  // count, the total and the payload all describe the rows on screen.
  useEffect(() => {
    if (!candidates.data) return;
    const listed = new Set(candidates.data.jobs.map((j) => j.consignmentId));
    setPicked((prev) => {
      const next = new Set([...prev].filter((id) => listed.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [candidates.data]);

  /** Ticked and on screen — the only ids ever sent. */
  const ticked = useMemo(
    () => jobs.map((j) => j.consignmentId).filter((id) => picked.has(id)),
    [jobs, picked],
  );
  const awaiting = ticked.filter(
    (id) => !pricing.prices.has(id) && !pricing.failed.has(id) && !pricing.unavailable.has(id),
  ).length;

  const create = useMutation({
    mutationFn: (consignmentIds: string[]) => api.createInvoice({ clientId, consignmentIds }),
    onSuccess: (inv) => {
      void qc.invalidateQueries({ queryKey: ['invoiceCandidates'] });
      onClose();
      reset();
      onCreated(inv.id);
    },
    // The server refuses, naming the jobs, rather than silently dropping one
    // that was billed or became unpriceable meanwhile. Reload the list so the
    // stale rows drop out, and forget prices so what is ticked is priced afresh.
    onError: (e: Error) => {
      flash(e.message);
      void candidates.refetch();
      resetPricing();
    },
  });

  const reset = () => {
    setClientId('');
    setPicked(new Set());
  };

  const dismiss = () => {
    onClose();
    reset();
  };

  const clearPicks = () => setPicked(new Set());

  const toggle = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Modal
      open={open}
      title="New invoice"
      width={900}
      onClose={dismiss}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-x-3 gap-y-2 sm:flex-nowrap">
          <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
            <span className="font-mono text-[11px] text-muted-foreground">
              {ticked.length === 0
                ? 'No jobs selected — the invoice opens empty'
                : `${ticked.length} job${ticked.length === 1 ? '' : 's'} · ${money(pricing.total)}`}
              {awaiting > 0 ? ` · pricing ${awaiting}…` : ''}
              {candidates.data?.client.taxExempt ? ' · tax exempt' : ''}
            </span>
            {pricing.error && (
              <>
                <span className="min-w-0 truncate text-[11px] text-destructive">
                  {pricing.error}
                </span>
                <Button variant="ghost" size="sm" onClick={() => pricing.retry()}>
                  Retry
                </Button>
              </>
            )}
          </div>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={dismiss}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              /* A customer is the only thing an invoice cannot be raised
                 without. Nothing ticked is a real answer: the header exists
                 first and jobs join it later. What is ticked must be priced. */
              disabled={create.isPending || !clientId || (ticked.length > 0 && !pricing.ready)}
              onClick={() => create.mutate(ticked)}
            >
              {ticked.length === 0 ? 'Create empty invoice' : `Create invoice`}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 py-3 sm:p-4">
        <div className="flex flex-col items-stretch gap-2 md:flex-row md:flex-wrap md:items-end">
          <label className="flex min-w-0 flex-col gap-1">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              Customer
            </span>
            <Select
              value={clientId}
              onChange={(e) => {
                setClientId(e.target.value);
                clearPicks();
              }}
              placeholder="Pick a customer"
              options={(clients.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
              style={{ width: phone ? '100%' : 220 }}
            />
            {pickedClient && (
              <span
                className={`max-w-full truncate text-[11px] md:max-w-[220px] ${pickedClient.email ? 'text-muted-foreground' : 'text-warning'}`}
                title={[pickedClient.email, ...pickedClient.ccEmails].filter(Boolean).join(', ')}
              >
                {pickedClient.email
                  ? `Sends to ${pickedClient.email}${pickedClient.ccEmails.length ? ` + ${pickedClient.ccEmails.length} cc` : ''}`
                  : 'No main email — add one on the Clients page'}
              </span>
            )}
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              Delivered
            </span>
            <Select
              value={range}
              onChange={(e) => {
                setRange(e.target.value as RangeKey);
                clearPicks();
              }}
              options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
              style={{ width: phone ? '100%' : 160 }}
            />
          </label>

          {range === 'custom' && (
            // Side by side on phones; from md up the wrapper dissolves and the
            // two inputs sit in the row exactly as before.
            <div className="grid grid-cols-2 gap-2 md:contents max-md:[&>*]:min-w-0">
              <Input
                type="date"
                value={custom.from}
                onChange={(e) => {
                  setCustom((c) => ({ ...c, from: e.target.value }));
                  clearPicks();
                }}
                style={{ width: phone ? '100%' : 150 }}
              />
              <Input
                type="date"
                value={custom.to}
                onChange={(e) => {
                  setCustom((c) => ({ ...c, to: e.target.value }));
                  clearPicks();
                }}
                style={{ width: phone ? '100%' : 150 }}
              />
            </div>
          )}

          <Button
            variant="utility"
            size="sm"
            className="self-start md:self-auto"
            disabled={!clientId || !!rangeError || candidates.isFetching}
            onClick={() => void candidates.refetch()}
          >
            {candidates.isFetching ? 'Loading…' : 'Refresh'}
          </Button>
        </div>

        {pickedClient?.billByHours && (
          <p className="text-[12px] text-muted-foreground">
            {pickedClient.name} pays by the hour. Create the invoice, then press Add shifts on it.
          </p>
        )}

        {rangeError ? (
          <p className="py-6 text-center text-[12px] text-destructive">{rangeError}</p>
        ) : !clientId ? (
          <p className="py-6 text-center text-[12px] text-muted-foreground">
            Pick a customer and a date range to list their delivered jobs — or create the
            invoice empty and add jobs to it later.
          </p>
        ) : candidates.isError ? (
          <div className="flex flex-wrap items-center justify-center gap-2 py-6 text-center text-[12px]">
            <span className="text-destructive">
              {candidates.error?.message ?? 'Could not load the jobs.'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={candidates.isFetching}
              onClick={() => void candidates.refetch()}
            >
              {candidates.isFetching ? 'Retrying…' : 'Retry'}
            </Button>
          </div>
        ) : !candidates.data || (candidates.isFetching && jobs.length === 0) ? (
          // Never claim "no jobs" from a list that is being replaced.
          <p className="py-6 text-center text-[12px] text-muted-foreground">Loading jobs…</p>
        ) : (
          <JobPicker
            jobs={jobs}
            truncated={candidates.data.truncated}
            limit={candidates.data.limit}
            picked={picked}
            pricing={pricing}
            onToggle={toggle}
            onSetAll={setPicked}
          />
        )}
      </div>
    </Modal>
  );
}

function JobPicker({
  jobs,
  truncated,
  limit,
  picked,
  pricing,
  onToggle,
  onSetAll,
}: {
  jobs: InvoiceCandidateDto[];
  truncated: boolean;
  limit: number;
  picked: ReadonlySet<string>;
  pricing: JobPricing;
  onToggle: (id: string, on: boolean) => void;
  onSetAll: (next: Set<string>) => void;
}) {
  // A job is only known to be bad once it has been priced (or found gone);
  // until then it may be ticked, and ticking is what finds out.
  const isBad = (id: string) =>
    pricing.prices.get(id)?.ok === false || pricing.unavailable.has(id);
  const selectable = jobs.filter((j) => !isBad(j.consignmentId));
  const bad = jobs.length - selectable.length;
  const allOn = selectable.length > 0 && selectable.every((j) => picked.has(j.consignmentId));

  if (jobs.length === 0) {
    return (
      <p className="py-6 text-center text-[12px] text-muted-foreground">
        No delivered, uninvoiced jobs for that customer in that range.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <Checkbox
          checked={allOn}
          disabled={selectable.length === 0}
          label={`Select all ${selectable.length}`}
          onChange={(e) =>
            onSetAll(e.target.checked ? new Set(selectable.map((j) => j.consignmentId)) : new Set())
          }
        />
        {bad > 0 && (
          <span className="text-[11px] text-hint-warning">
            {bad} cannot be invoiced and cannot be ticked
          </span>
        )}
      </div>

      {truncated && (
        <p className="text-[11px] text-muted-foreground">
          Showing the oldest {limit} jobs — narrow the dates to see the rest.
        </p>
      )}

      <div className="max-h-[340px] overflow-auto rounded-md border">
        {jobs.map((j) => {
          const id = j.consignmentId;
          const priced = pricing.prices.get(id);
          const gone = pricing.unavailable.has(id);
          const on = picked.has(id);
          return (
            <div
              key={id}
              className={cn(
                'grid min-w-[560px] grid-cols-[28px_110px_90px_1fr_70px_90px] items-center gap-2 border-b px-3 py-2 text-[11px] last:border-b-0',
                (priced?.ok === false || gone) && 'bg-muted/40',
              )}
            >
              <Checkbox
                checked={on}
                disabled={priced?.ok === false || gone}
                onChange={(e) => onToggle(id, e.target.checked)}
              />
              <span className="font-mono font-medium text-foreground">{j.orderNo}</span>
              <span className="font-mono text-muted-foreground">
                {j.deliveredAt ? businessDate(j.deliveredAt) : '—'}
              </span>
              <span className="min-w-0">
                <span className="block truncate">
                  {j.receiverName}
                  <span className="ml-1 text-muted-foreground">{j.receiverCity}</span>
                </span>
                {gone ? (
                  <span className="block truncate text-hint-warning">
                    No longer available to invoice
                  </span>
                ) : priced && !priced.ok ? (
                  <span className="block truncate text-hint-warning">{priced.problem}</span>
                ) : priced?.ok && priced.warnings.length > 0 ? (
                  <span className="block truncate text-hint-warning">
                    {priced.warnings.join(' · ')}
                  </span>
                ) : null}
                {/* Once priced, the server's figures; until then the two stops
                    as listed, with free and charged left off. */}
                {priced?.ok ? (
                  <WaitBreakdown
                    className="mt-0.5"
                    pickupMinutes={priced.pickupWaitMinutes}
                    deliveryMinutes={priced.deliveryWaitMinutes}
                    totalMinutes={priced.waitMinutes}
                    freeMinutes={priced.freeWaitMinutes}
                    chargedMinutes={priced.chargedWaitMinutes}
                  />
                ) : (
                  <WaitBreakdown
                    className="mt-0.5"
                    priced={false}
                    pickupMinutes={j.pickupWaitMinutes}
                    deliveryMinutes={j.deliveryWaitMinutes}
                    totalMinutes={combinedWait(j.pickupWaitMinutes, j.deliveryWaitMinutes)}
                    freeMinutes={null}
                    chargedMinutes={null}
                  />
                )}
              </span>
              <span className="text-right font-mono">{j.qty}</span>
              <span className="flex flex-col items-end font-mono">
                {gone ? (
                  <span className="text-muted-foreground">Gone</span>
                ) : priced?.ok ? (
                  <>
                    <span className="font-semibold">{money(priced.grandTotal)}</span>
                    {priced.rateCard ? (
                      <span
                        className="max-w-full truncate font-sans text-[10px] text-muted-foreground"
                        title={`Priced from ${priced.rateCard.name}`}
                      >
                        {priced.rateCard.name}
                      </span>
                    ) : (
                      priced.rateCardId === null && (
                        <span className="text-[10px] text-muted-foreground">No rate card</span>
                      )
                    )}
                  </>
                ) : priced ? (
                  '—'
                ) : on && pricing.failed.has(id) ? (
                  <span className="text-hint-warning">Not priced</span>
                ) : on ? (
                  // Ticked and waiting: pending, or inside the debounce window.
                  <span className="text-muted-foreground">Pricing…</span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
