import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Checkbox,
  ConfirmDialog,
  Icon,
  Input,
  Modal,
  Select,
  Switch,
  Textarea,
} from '@/ui';
import { cn } from '@/lib/utils';
import { useToast } from '@/components/Toast';
import {
  api,
  ApiError,
  type InvoiceDetailDto,
  type InvoiceLineDto,
  type InvoiceStatusDto,
  type UseCardPricesDto,
} from '@/lib/api';
import { useAuth } from '@/state/AuthProvider';
import { businessClock, businessDate, formatInZone } from '@/domain/businessTime';
import { hms } from '@/domain/shifts';
import { statusLabel } from '@/domain/status';
import { signedMoney } from '@/features/quotes/format';
import { RANGES, rangeFor, type RangeKey } from './dateRanges';
import { InvoicePricePanel } from './components/InvoicePricePanel';
import { BillToModal } from './components/BillToModal';
import {
  AdminTag,
  CARD,
  Chip,
  CountChip,
  Label,
  NUM,
  diffTone,
  type ChipTone,
} from './components/invoice-panel/invoiceUi';
import { PIN, RIGHT, TD, TF, TH } from './components/invoiceTable';
import { InvoiceShifts } from './components/invoice-shifts/InvoiceShifts';
import { invoiceCounts } from './components/invoice-shifts/shiftMoney';
import { useShiftCandidates } from './components/invoice-shifts/useShiftCandidates';
import { useJobPricing } from './hooks/useJobPricing';
import { WaitBreakdown, combinedWait } from './components/WaitBreakdown';
import { priceChangesOf, repricedNote } from './priceChanges';
import { movedOffDelivered } from './movedOffDelivered';

/*
 * One invoice: a summary strip (who is billed, its dates, what is on it and
 * what it comes to), the jobs on it, and the prices and details of whichever
 * job is selected, in a panel that stays in view while the list scrolls.
 *
 * Open and Closed differ in exactly one way — whether jobs may join or leave —
 * so a biller can stop the intake and still fix the numbers. Approving freezes
 * everything and puts a name against it, which is why it is the only state
 * that cannot be edited through.
 */

const money = (n: number) => `$${n.toFixed(2)}`;
/** Bare two-decimal figure for the jobs table, as the mockup and PriceTab's `fmt`. */
const fig = (n: number) => n.toFixed(2);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Whole cents: "the same as the rate card" means equal to the cent. */
const cents = (n: number) => Math.round(n * 100);
/** A percentage as typed, without float noise or trailing zeros: 5, 7.5, 12.25. */
const pctLabel = (n: number) => String(Number(n.toFixed(2)));

/** A calendar day (invoiceDate, dueDate) as a date picker wants it: the stored day, as-is. */
const day = (iso: string) => iso.slice(0, 10);
/** The same calendar day for reading, "Dec 7, 2026". Stored as midnight UTC, so read in UTC, never zoned. */
const calendarLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
/** A moment (deliveredAt in the add-jobs list): the business-zone day it fell on. */
const momentDay = (iso: string | null) => (iso ? businessDate(iso) : '—');
/** A moment for reading (created, approved, sent): its business-zone day, "Dec 7, 2026". */
const momentLabel = (iso: string) =>
  formatInZone(iso, { month: 'short', day: 'numeric', year: 'numeric' }, 'en-US');
/** "Dec 7": the Delivered column, with the time beneath it. */
const monthDay = (iso: string) => formatInZone(iso, { month: 'short', day: 'numeric' }, 'en-US');

const STATUS: Record<InvoiceStatusDto, { tone: ChipTone; label: string }> = {
  OPEN: { tone: 'amber', label: 'Open' },
  CLOSED: { tone: 'sky', label: 'Closed' },
  APPROVED: { tone: 'green', label: 'Approved & locked' },
};

/*
 * The summary strip is one column on a phone, two on a tablet and four from
 * xl. A rule sits only between neighbours, so each column says which edge it
 * draws at which width.
 */
const SUM_COL = 'min-w-0 border-line-subtle px-5 py-4';
const SUM_EDGE = [
  '',
  'border-t md:border-t-0 md:border-l',
  'border-t xl:border-t-0 xl:border-l',
  'border-t md:border-l xl:border-t-0',
];
const DT = 'text-muted-foreground';
const DD = 'min-w-0 break-words font-medium text-foreground';

/* The jobs table. */
/** Base, Services, Levy and Tax: shown only where there is room. The total always is. */
const WIDE = 'hidden min-[1500px]:table-cell';

export function InvoiceDetailPage() {
  const { invoiceId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { flash } = useToast();
  // Presentation only: the server refuses the admin-only actions to anyone else.
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [sending, setSending] = useState(false);
  const [billToOpen, setBillToOpen] = useState(false);
  const [confirmApprove, setConfirmApprove] = useState(false);
  const [confirmCard, setConfirmCard] = useState(false);

  const invoice = useQuery({
    queryKey: ['invoice', invoiceId],
    queryFn: () => api.getInvoice(invoiceId),
    enabled: Boolean(invoiceId),
  });

  const inv = invoice.data;
  const locked = inv?.status === 'APPROVED';
  const open = inv?.status === 'OPEN';
  // Asked only while shifts can still be added.
  const shiftsToBill = useShiftCandidates(inv?.client.id ?? '', {}, open).data;

  // Keep a job selected so the right pane is never pointlessly empty.
  useEffect(() => {
    if (!inv) return;
    if (selected && inv.lines.some((l) => l.id === selected)) return;
    setSelected(inv.lines[0]?.id ?? null);
  }, [inv, selected]);

  /** Every mutation answers with the whole invoice, so one setter serves all. */
  const landed = (next: InvoiceDetailDto, note: string) => {
    qc.setQueryData(['invoice', invoiceId], next);
    void qc.invalidateQueries({ queryKey: ['invoices'] });
    flash(note);
  };
  const failed = (e: Error) => flash(e.message);
  /*
   * The order may have been moved off Delivered since this page loaded. Read
   * the invoice again then, so the job is marked and stops offering a new price.
   */
  const priceRefused = (e: Error) => {
    failed(e);
    if (e instanceof ApiError && e.code === 'JOB_NOT_DELIVERED') {
      void qc.invalidateQueries({ queryKey: ['invoice', invoiceId] });
    }
  };
  /*
   * A job's price moved (hand edit, Reprice, a card/quote switch or a quote
   * version picked): its price
   * history may have a new row, and the quote-vs-invoice report reads the
   * line's total and where it was priced from. The order's own quotes carry the
   * same log into Task History, so that copy goes stale too.
   */
  const priceMoved = (next: InvoiceDetailDto, lineId: string) => {
    void qc.invalidateQueries({ queryKey: ['invoice-line-price-log', invoiceId, lineId] });
    void qc.invalidateQueries({ queryKey: ['quote-report'] });
    const consignmentId = next.lines.find((l) => l.id === lineId)?.consignment.id;
    if (consignmentId) void qc.invalidateQueries({ queryKey: ['consignment-quotes', consignmentId] });
  };

  const setStatus = useMutation({
    mutationFn: (status: 'OPEN' | 'CLOSED') => api.updateInvoice(invoiceId, { status }),
    onSuccess: (r) => landed(r, r.status === 'OPEN' ? 'Invoice re-opened' : 'Invoice closed'),
    onError: failed,
  });

  const setBillTo = useMutation({
    mutationFn: (billTo: Parameters<typeof api.updateInvoice>[1]['billTo']) =>
      api.updateInvoice(invoiceId, { billTo }),
    onSuccess: (r) => {
      setBillToOpen(false);
      landed(
        r,
        r.billToOverride ? 'Bill To overridden for this invoice' : 'Back to the customer’s details',
      );
    },
    onError: failed,
  });

  /*
   * Saved on change, not behind a Save button: a date picker commits a whole
   * date at once, so there is no half-typed state to protect against, and a
   * button would only be one more way to lose the edit by navigating away.
   */
  const setDates = useMutation({
    mutationFn: (body: { invoiceDate?: string; dueDate?: string }) =>
      api.updateInvoice(invoiceId, body),
    onSuccess: (r) => landed(r, 'Dates updated'),
    onError: failed,
  });

  /** The invoice discount: a percentage off the whole total, after tax. */
  const setDiscount = useMutation({
    mutationFn: (discountPct: number) => api.updateInvoice(invoiceId, { discountPct }),
    onSuccess: (r) => {
      const pct = r.discountPct ?? 0;
      landed(r, pct > 0 ? `Discount set to ${pctLabel(pct)}%` : 'Discount removed');
    },
    onError: failed,
  });

  const approve = useMutation({
    mutationFn: () => api.approveInvoice(invoiceId),
    onSuccess: (r) => landed(r, 'Approved and locked'),
    onError: failed,
  });

  /*
   * Approve & lock. The invoice is read again first: dispatch may have moved an
   * order since this page loaded, the server allows the approval all the same,
   * and whoever approves has to be told.
   */
  const startApprove = useMutation({
    mutationFn: () => invoice.refetch({ throwOnError: true }),
    onSuccess: ({ data }) => {
      if (!data) return;
      if (priceChangesOf(data).length > 0 || data.lines.some(movedOffDelivered)) setConfirmApprove(true);
      else approve.mutate();
    },
    onError: failed,
  });

  const unapprove = useMutation({
    mutationFn: () => api.unapproveInvoice(invoiceId),
    onSuccess: (r) => landed(r, 'Un-approved — it is editable again'),
    onError: failed,
  });

  const editLine = useMutation({
    mutationFn: (vars: { lineId: string; body: Parameters<typeof api.editInvoiceLine>[2] }) =>
      api.editInvoiceLine(invoiceId, vars.lineId, vars.body),
    onSuccess: (r, vars) => {
      landed(r, 'Price updated');
      priceMoved(r, vars.lineId);
    },
    onError: failed,
  });

  const reprice = useMutation({
    mutationFn: (lineId: string) => api.repriceInvoiceLine(invoiceId, lineId),
    onSuccess: (r, lineId) => {
      landed(r, repricedNote(r, lineId));
      priceMoved(r, lineId);
    },
    onError: priceRefused,
  });

  /** Admin only: charge one row of a quoted job from the rate card or the quote. */
  const switchSource = useMutation({
    mutationFn: (vars: { lineId: string; key: string; source: 'CARD' | 'QUOTE' }) =>
      api.setInvoiceLinePriceSource(invoiceId, vars.lineId, { key: vars.key, source: vars.source }),
    onSuccess: (r, vars) => {
      landed(r, `Price switched to ${vars.source === 'CARD' ? 'card' : 'quoted'} price.`);
      priceMoved(r, vars.lineId);
    },
    onError: failed,
  });

  /** Admin only: price one job from a chosen saved quote version, or the rate card alone. */
  const pickQuote = useMutation({
    mutationFn: (vars: { lineId: string; quoteId: string | null }) =>
      api.setInvoiceLineQuote(invoiceId, vars.lineId, vars.quoteId),
    onSuccess: (r, vars) => {
      landed(r, pickQuoteNote(r, vars.lineId, vars.quoteId));
      priceMoved(r, vars.lineId);
    },
    onError: priceRefused,
  });

  /*
   * Admin only: every job repriced from the rate card as if it had no quote.
   * Jobs the card cannot price are left as they were and named in the toast.
   * Many prices may have moved, so every job's history and quotes go stale.
   */
  const cardPrices = useMutation({
    mutationFn: () => api.applyInvoiceCardPrices(invoiceId),
    onSuccess: (r) => {
      landed(r.invoice, cardPricesNote(r));
      void qc.invalidateQueries({ queryKey: ['invoice-line-price-log', invoiceId] });
      void qc.invalidateQueries({ queryKey: ['quote-report'] });
      for (const l of r.invoice.lines) {
        void qc.invalidateQueries({ queryKey: ['consignment-quotes', l.consignment.id] });
      }
    },
    onError: failed,
  });

  const removeLine = useMutation({
    mutationFn: (lineId: string) => api.removeInvoiceLine(invoiceId, lineId),
    onSuccess: (r) => {
      landed(r, 'Job removed and returned to the pool');
      // The job is billable again: any cached "add jobs" list predates that.
      void qc.invalidateQueries({ queryKey: ['invoiceCandidates'] });
    },
    onError: failed,
  });

  const addLines = useMutation({
    mutationFn: (ids: string[]) => api.addInvoiceLines(invoiceId, ids),
    onSuccess: (r) => {
      setAdding(false);
      landed(r, 'Jobs added');
      void qc.invalidateQueries({ queryKey: ['invoiceCandidates'] });
    },
    onError: (e: Error) => {
      failed(e);
      // The server refuses the whole batch and names the jobs it would not
      // take. The dialog stays open, so refetch the list: whatever was billed
      // meanwhile drops out of it instead of being offered again.
      void qc.invalidateQueries({ queryKey: ['invoiceCandidates'] });
      // The refusal may be that the invoice was approved or closed meanwhile:
      // refetch it so the page stops offering what it can no longer do.
      void qc.invalidateQueries({ queryKey: ['invoice', invoiceId] });
    },
  });

  const print = useMutation({
    mutationFn: () => api.invoicePdf(invoiceId),
    // Opened in a tab rather than downloaded, so the operator gets the
    // browser's own print dialog — the same choice the docket makes.
    onSuccess: (blob) => {
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    },
    onError: failed,
  });

  const busy =
    editLine.isPending ||
    reprice.isPending ||
    removeLine.isPending ||
    setStatus.isPending ||
    switchSource.isPending ||
    pickQuote.isPending ||
    cardPrices.isPending;

  if (invoice.isPending) {
    return <p className="p-4 text-[12px] text-muted-foreground sm:p-6">Loading…</p>;
  }
  if (!inv) {
    return <p className="p-4 text-[12px] text-muted-foreground sm:p-6">Invoice not found.</p>;
  }

  const line = inv.lines.find((l) => l.id === selected) ?? null;
  const hasLines = inv.lines.length > 0;
  const shifts = inv.shiftLines ?? [];
  const hasShifts = shifts.length > 0;
  // Other customers see nothing about shifts.
  const paysByHour =
    open &&
    shiftsToBill !== undefined &&
    (shiftsToBill.billByHours || shiftsToBill.data.length > 0);
  const showShifts = hasShifts || paysByHour;
  const missingRate = shifts.some((l) => l.hourlyRate === null);
  const subTotal = inv.baseTotal + inv.serviceTotal + inv.levyTotal + (inv.shiftTotal ?? 0);
  // The invoice's tax and total hold the shifts too; the jobs table adds up its own rows.
  const jobsOnly = (whole: number, of: 'taxAmount' | 'grandTotal') =>
    (cents(whole) - cents(shifts.reduce((sum, l) => sum + l[of], 0))) / 100;
  // Quoted prices that differ from the rate card: approving them is a
  // decision, so they are put in front of whoever approves.
  const changes = priceChangesOf(inv);
  // Orders moved off Delivered since they were invoiced: still charged here,
  // which is allowed, but not without whoever approves being told.
  const moved = inv.lines.filter(movedOffDelivered);
  const qs = inv.quoteSummary;
  // A quoted job has a card price only if the card matched it; any other job
  // only if it was priced on a card at all.
  const cardPriceable = inv.lines.some((l) =>
    l.priceSource === 'QUOTE' ? l.cardGrandTotal !== null : l.rateCardId !== null,
  );
  // The invoice's tax rate; a job may carry its own, which the totals use.
  const taxDiffers = inv.lines.some((l) => Number(l.taxPct ?? inv.taxPct) !== Number(inv.taxPct));
  // Most cards carry no levy, and a column of zeros is only noise.
  const showLevy = inv.levyTotal !== 0;
  const weightLb = Number(inv.totalWeightLb);

  return (
    /*
     * The page scrolls as one inside the console's <main>. From xl the job
     * panel sits beside the list, sticks 16px below the nav, is as tall as the
     * screen allows (58px nav + 16px above + 16px below) and scrolls inside
     * itself. Below xl it stacks under the list at its natural height.
     */
    <div className="mx-auto w-full max-w-[1720px] px-3 pb-6 pt-4 text-[13px] text-body sm:px-6 sm:pt-5">
      {/* ------------------------------------------------------- header */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-2.5">
          <button
            type="button"
            onClick={() => navigate('/finance/invoices')}
            aria-label="Back to invoices"
            title="Back to invoices"
            className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-[9px] border border-transparent text-body hover:border-border hover:bg-card"
          >
            <Icon name="chevronLeft" size={16} />
          </button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="font-display text-[24px] font-bold tracking-[-0.01em] text-foreground">
                Invoice {inv.number}
              </h1>
              <Chip
                tone={STATUS[inv.status].tone}
                className="rounded-[7px] px-[9px] py-[3px] text-[12px]"
              >
                {STATUS[inv.status].label}
              </Chip>
            </div>
            <p className="mt-[5px] text-muted-foreground">
              <b className="font-semibold text-body">
                {inv.client.name} ({inv.client.code})
              </b>
              {` · ${invoiceCounts(inv.lines.length, shifts.length)} · created ${momentLabel(inv.createdAt)}, ${businessClock(inv.createdAt)}`}
              {inv.createdBy && ` by ${inv.createdBy.email}`}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!locked && (
            <label className="mr-1 flex min-h-9 cursor-pointer items-center gap-2 text-[12.5px] sm:min-h-0">
              <Switch
                checked={open}
                disabled={setStatus.isPending}
                // `e`, not a boolean: this Switch hands its onChange a
                // synthetic event, and an object is always truthy — which is
                // why every toggle used to send OPEN and nothing ever closed.
                onChange={(e) => setStatus.mutate(e.target.checked ? 'OPEN' : 'CLOSED')}
              />
              {open
                ? `Open — jobs ${showShifts ? 'and shifts ' : ''}can be added`
                : `Closed — no more jobs${showShifts ? ' or shifts' : ''}`}
            </label>
          )}
          <Button
            variant="utility"
            size="md"
            leadingIcon={<Icon name="download" size={15} />}
            disabled={print.isPending}
            onClick={() => print.mutate()}
          >
            Print
          </Button>
          {/*
            Disabled, with the reason on hover, rather than hidden: a missing
            button reads as "this system cannot email invoices", when the truth
            is "not until it is approved".
          */}
          <Button
            variant="utility"
            size="md"
            leadingIcon={<Icon name="mail" size={15} />}
            disabled={!locked || !(hasLines || hasShifts)}
            title={
              !locked
                ? 'Approve & lock the invoice first: customers only receive final numbers'
                : !(hasLines || hasShifts)
                  ? 'There are no consignments on this invoice'
                  : undefined
            }
            onClick={() => setSending(true)}
          >
            Send invoice
          </Button>
          {locked ? (
            <Button
              variant="utility"
              size="md"
              disabled={unapprove.isPending}
              onClick={() => unapprove.mutate()}
            >
              Un-approve
            </Button>
          ) : (
            <Button
              variant="primary"
              size="md"
              leadingIcon={<Icon name="check" size={15} />}
              disabled={
                startApprove.isPending ||
                approve.isPending ||
                !(hasLines || hasShifts) ||
                missingRate
              }
              onClick={() => startApprove.mutate()}
            >
              Approve &amp; lock
            </Button>
          )}
          {!locked && missingRate && (
            // A line of its own that adds no width, so the buttons stay where they are.
            <p className="-mr-2 w-0 min-w-full text-[12px] text-hint-warning-strong sm:text-right">
              Set the rate of every shift to approve
            </p>
          )}
        </div>
      </div>

      {/* ------------------------------------------------- summary strip */}
      <section
        className={cn(
          CARD,
          'grid grid-cols-1 md:grid-cols-2 xl:[grid-template-columns:1.05fr_1.15fr_.85fr_1.25fr]',
        )}
      >
        <div className={cn(SUM_COL, SUM_EDGE[0])}>
          <Label>Bill to</Label>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words text-[15px] font-bold text-foreground">
              {inv.billTo.name}
            </span>
            {inv.billToOverride && <Chip tone="amber">Override</Chip>}
          </div>
          <div className="mt-0.5">
            {[inv.billTo.line1, inv.billTo.line2, inv.billTo.cityLine]
              .filter(Boolean)
              .map((l) => (
                <div key={l} className="break-words">
                  {l}
                </div>
              ))}
          </div>
          {!locked && (
            <button
              type="button"
              onClick={() => setBillToOpen(true)}
              className="mt-2 min-h-9 font-semibold text-primary underline-offset-2 hover:underline sm:min-h-0"
            >
              {inv.billToOverride ? 'Edit override' : 'Override bill-to'}
            </button>
          )}
        </div>

        <div className={cn(SUM_COL, SUM_EDGE[1])}>
          <Label>Dates &amp; status</Label>
          <dl className="grid grid-cols-[112px_minmax(0,1fr)] gap-x-3 gap-y-[7px]">
            <dt className={cn(DT, !locked && 'pt-[5px]')}>Invoice date</dt>
            <dd className={DD}>
              <DateField
                label="Invoice date"
                value={inv.invoiceDate}
                editable={!locked}
                busy={setDates.isPending}
                onChange={(invoiceDate) => setDates.mutate({ invoiceDate })}
              />
            </dd>
            <dt className={cn(DT, !locked && 'pt-[5px]')}>Due</dt>
            <dd className={cn(DD, 'flex flex-wrap items-center gap-x-1.5')}>
              <DateField
                label="Due date"
                value={inv.dueDate}
                editable={!locked}
                busy={setDates.isPending}
                onChange={(dueDate) => setDates.mutate({ dueDate })}
              />
              {/* The gap, spelled out. The due date is computed once at creation
                  from the customer's terms and then stands on its own, so the two
                  can drift apart — better to see by how much than to assume. */}
              <span className="font-normal text-muted-foreground">
                {plural(termDays(inv.invoiceDate, inv.dueDate), 'day', 'days')}
              </span>
            </dd>
            <dt className={DT}>Approved</dt>
            <dd className={DD}>
              {inv.approvedBy
                ? `${inv.approvedBy.email}${inv.approvedAt ? ` · ${momentLabel(inv.approvedAt)}` : ''}`
                : 'Not yet'}
            </dd>
            <dt className={DT}>Last sent</dt>
            <dd className={DD}>
              {inv.sends.length === 0 ? (
                <>
                  Never
                  {!inv.billTo.email && (
                    <span className="font-normal text-muted-foreground">
                      {' · no customer email'}
                    </span>
                  )}
                </>
              ) : (
                <>
                  {`${inv.sends[0].to.join(', ')} · ${momentLabel(inv.sends[0].sentAt)}`}
                  {inv.sends.length > 1 && (
                    <span className="font-normal text-muted-foreground">
                      {` (${inv.sends.length} sends)`}
                    </span>
                  )}
                </>
              )}
            </dd>
          </dl>
        </div>

        <div className={cn(SUM_COL, SUM_EDGE[2])}>
          <Label>Contents</Label>
          <dl className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-[7px]">
            {(hasLines || !hasShifts) && (
              <>
                <dt className={DT}>Jobs</dt>
                <dd className={DD}>{inv.consignmentCount}</dd>
                <dt className={DT}>Items</dt>
                <dd className={DD}>{plural(inv.totalQty, 'piece', 'pieces')}</dd>
                <dt className={DT}>Weight</dt>
                <dd className={DD}>
                  {weightLb > 0 ? (
                    `${Number(weightLb.toFixed(2))} lb`
                  ) : (
                    <>
                      — <span className="font-normal text-muted-foreground">not recorded</span>
                    </>
                  )}
                </dd>
              </>
            )}
            {hasShifts && (
              <>
                <dt className={DT}>Driver shifts</dt>
                <dd className={DD}>{shifts.length}</dd>
                <dt className={DT}>Billed hours</dt>
                <dd className={DD}>{hms(shifts.reduce((sum, l) => sum + l.billedSeconds, 0))}</dd>
              </>
            )}
            <dt className={DT}>Currency</dt>
            <dd className={DD}>{inv.currency}</dd>
            <dt className={DT}>Tax rate</dt>
            <dd className={DD}>
              {inv.taxPct === 0 ? 'Exempt' : `${inv.taxPct}%`}
              {taxDiffers && (
                <span className="font-normal text-muted-foreground"> · some jobs differ</span>
              )}
            </dd>
          </dl>
        </div>

        <div className={cn(SUM_COL, SUM_EDGE[3])}>
          <Label>Price summary</Label>
          <SumRow label="Base" value={inv.baseTotal} />
          <SumRow label="Additional services" value={inv.serviceTotal} />
          {/* One row per levy rate, because jobs priced on different cards
              carry different percentages and the rate is what gets queried. */}
          {inv.levyBreakdown.length === 0 ? (
            <SumRow label="Levy" value={0} />
          ) : (
            inv.levyBreakdown.map((l) => <SumRow key={l.pct} label={l.label} value={l.amount} />)
          )}
          {hasShifts && <SumRow label="Driver shifts" value={inv.shiftTotal} />}
          <SumRow label="Subtotal" value={subTotal} />
          <SumRow label={taxDiffers ? 'Tax' : `Tax ${inv.taxPct}%`} value={inv.taxTotal} />
          {/* Taken off the total after tax, so it sits below Tax and above what is payable. */}
          {(inv.discountAmount ?? 0) > 0 && (
            <SumRow
              label={`Discount (${pctLabel(inv.discountPct ?? 0)}%)`}
              value={inv.discountAmount ?? 0}
              minus
            />
          )}
          <div className="mt-2 flex items-end justify-between gap-3 border-t border-dashed border-input pt-2.5">
            <span className="text-[14px] font-bold text-foreground">Grand total</span>
            <span className="whitespace-nowrap">
              <span
                className={cn(
                  NUM,
                  'text-[28px] font-semibold leading-none tracking-[-0.02em] text-foreground',
                )}
              >
                {money(inv.grandTotal)}
              </span>
              <span className="ml-[5px] text-[12px] font-semibold text-muted-foreground">
                {inv.currency}
              </span>
            </span>
          </div>
          {qs.quotedJobs - qs.jobsWithoutCardPrice > 0 && (
            <div className="mt-1.5 text-right text-[12px] text-muted-foreground">
              {cents(qs.deltaVsCard) === 0 ? (
                'Same as the rate card'
              ) : (
                <Chip tone={diffTone(qs.deltaVsCard)}>
                  {signedMoney(qs.deltaVsCard)} vs rate card
                </Chip>
              )}
            </div>
          )}
          {/* Keyed on the saved value so the box resets whenever the server answers. */}
          <DiscountField
            key={inv.discountPct ?? 0}
            value={inv.discountPct ?? 0}
            disabled={locked}
            busy={setDiscount.isPending}
            onApply={(pct) => setDiscount.mutate(pct)}
          />
        </div>
      </section>

      {/* The money difference is in the summary above; this says where it came from. */}
      {qs.quotedJobs > 0 && (
        <p className="mt-3.5 flex items-center gap-[9px] rounded-[11px] border border-banner-info-line bg-banner-info px-3.5 py-[9px] text-banner-info-text">
          <Icon name="receipt" size={15} className="shrink-0" />
          <span>
            <b className="font-bold">{plural(qs.quotedJobs, 'job', 'jobs')}</b> priced from a quote
            {' · '}
            <b className="font-bold">{plural(qs.changedPrices, 'price', 'prices')}</b>{' '}
            {qs.changedPrices === 1 ? 'differs' : 'differ'} from the rate card
            {qs.jobsWithoutCardPrice > 0 && ` · ${qs.jobsWithoutCardPrice} with no rate card price`}
            {qs.mismatchedQuotes > 0 &&
              ` · ${plural(qs.mismatchedQuotes, 'quote', 'quotes')} didn't match their order`}
          </span>
        </p>
      )}

      {/* ----------------------------------------------- jobs + job panel */}
      <div
        className={cn(
          'mt-3.5 grid grid-cols-1 items-start gap-4',
          hasLines && 'xl:grid-cols-[minmax(0,1fr)_clamp(540px,42%,660px)]',
        )}
      >
        <section className={cn(CARD, 'min-w-0 overflow-hidden')}>
          <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-border px-4 py-3">
            <h2 className="flex items-center gap-2 text-[15px] font-bold text-foreground">
              Jobs on this invoice <CountChip>{inv.lines.length}</CountChip>
            </h2>
            <div className="flex flex-wrap items-center gap-2">
              {isAdmin && !locked && hasLines && (
                <Button
                  variant="utility"
                  size="sm"
                  leadingIcon={<Icon name="refresh" size={14} />}
                  disabled={busy || !cardPriceable}
                  title={cardPriceable ? undefined : 'No job on this invoice has a rate card price'}
                  onClick={() => setConfirmCard(true)}
                >
                  Use card price for all jobs <AdminTag />
                </Button>
              )}
              {open && (
                <Button
                  variant="utility"
                  size="sm"
                  leadingIcon={<Icon name="plus" size={14} />}
                  onClick={() => setAdding(true)}
                >
                  Add jobs
                </Button>
              )}
            </div>
          </div>

          {hasLines ? (
            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-0">
                <thead>
                  <tr>
                    <th className={cn(TH, 'pl-4')}>Consignment</th>
                    <th className={TH}>Delivered</th>
                    <th className={TH}>Receiver</th>
                    <th className={TH}>Level</th>
                    <th className={cn(TH, 'text-right')}>Qty</th>
                    <th className={cn(TH, WIDE, 'text-right')}>Base</th>
                    <th className={cn(TH, WIDE, 'text-right')}>Services</th>
                    {showLevy && <th className={cn(TH, WIDE, 'text-right')}>Levy</th>}
                    <th className={cn(TH, WIDE, 'text-right')}>Tax</th>
                    <th className={cn(TH, PIN, 'pr-4 text-right')}>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {inv.lines.map((l) => (
                    <JobRow
                      key={l.id}
                      line={l}
                      showLevy={showLevy}
                      selected={l.id === selected}
                      onSelect={() => setSelected(l.id)}
                    />
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <td colSpan={4} className={cn(TF, 'pl-4')}>
                      Total
                    </td>
                    <td className={cn(TF, RIGHT)}>{inv.totalQty}</td>
                    <td className={cn(TF, RIGHT, WIDE)}>{fig(inv.baseTotal)}</td>
                    <td className={cn(TF, RIGHT, WIDE)}>{fig(inv.serviceTotal)}</td>
                    {showLevy && <td className={cn(TF, RIGHT, WIDE)}>{fig(inv.levyTotal)}</td>}
                    <td className={cn(TF, RIGHT, WIDE)}>{fig(jobsOnly(inv.taxTotal, 'taxAmount'))}</td>
                    {/* The sum of the job totals above it — before the invoice
                        discount, which is taken off the whole and shown in the summary. */}
                    <td className={cn(TF, RIGHT, PIN, 'pr-4')}>
                      {fig(jobsOnly(inv.totalBeforeDiscount ?? inv.grandTotal, 'grandTotal'))}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
            <p className="px-4 py-6 text-[12.5px] text-muted-foreground">
              No jobs on this invoice.
              {open ? ' Press Add jobs.' : hasShifts ? '' : ' Re-open it to add some.'}
            </p>
          )}

          {(open || hasLines) && (
            <p className="flex items-center gap-2 px-4 py-3.5 text-[12.5px] text-muted-foreground">
              <Icon name="note" size={15} className="shrink-0" />
              <span>
                {open && `Only delivered jobs for ${inv.client.name} can be added. `}
                {hasLines && 'Click a row to see its prices and details.'}
              </span>
            </p>
          )}
        </section>

        {/* Behind hasLines rather than line, so the layout does not jump on the
            first render before the auto-select effect has picked a row. */}
        {hasLines && (
          <aside
            className={cn(
              CARD,
              'flex flex-col overflow-hidden xl:sticky xl:top-4 xl:max-h-[calc(100vh-90px)] xl:min-h-[440px]',
            )}
          >
            {line && (
              <InvoicePricePanel
                invoiceId={inv.id}
                line={line}
                editable={!locked}
                busy={busy}
                canRemove={open}
                onSave={(body) => editLine.mutate({ lineId: line.id, body })}
                onReprice={() => reprice.mutate(line.id)}
                onRemove={() => removeLine.mutate(line.id)}
                onSwitchSource={(key, source) =>
                  switchSource.mutate({ lineId: line.id, key, source })
                }
                onPickQuote={(quoteId) => pickQuote.mutate({ lineId: line.id, quoteId })}
              />
            )}
          </aside>
        )}
      </div>

      {showShifts && (
        <InvoiceShifts
          inv={inv}
          waiting={shiftsToBill?.data.length}
          landed={landed}
          failed={failed}
        />
      )}

      <AddJobsModal
        open={adding}
        invoiceId={invoiceId}
        clientId={inv.client.id}
        busy={addLines.isPending}
        onClose={() => setAdding(false)}
        onAdd={(ids) => addLines.mutate(ids)}
      />

      <ConfirmDialog
        open={confirmApprove}
        title={
          moved.length === 0
            ? 'Approve with price changes?'
            : changes.length === 0
              ? 'Approve with jobs no longer Delivered?'
              : 'Approve this invoice?'
        }
        confirmLabel="Approve invoice"
        busy={approve.isPending}
        onCancel={() => setConfirmApprove(false)}
        onConfirm={() =>
          approve.mutate(undefined, { onSettled: () => setConfirmApprove(false) })
        }
        body={
          <div className="flex flex-col gap-2">
            {moved.length > 0 && (
              <>
                <p className="text-[12px] font-medium">
                  {moved.length === 1
                    ? '1 job is no longer Delivered. It stays on the invoice at its price:'
                    : `${moved.length} jobs are no longer Delivered. They stay on the invoice at their prices:`}
                </p>
                <ul className="flex max-h-[280px] flex-col gap-1 overflow-auto text-[12px]">
                  {moved.map((l) => (
                    <li key={l.id}>
                      {`${l.consignment.orderNo} · now ${statusLabel(l.consignment.status)} · ${money(l.grandTotal)}`}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {changes.length > 0 && (
              <>
                {moved.length > 0 && <p className="text-[12px] font-medium">Price changes:</p>}
                <ul className="flex max-h-[280px] flex-col gap-1 overflow-auto text-[12px]">
                  {changes.map((c, i) => (
                    <li key={`${c.orderNo}-${c.label}-${i}`}>
                      {`${c.orderNo} · ${c.label}: rate card ${c.card === null ? 'none' : money(c.card)} → charged ${money(c.charged)} — ${c.reason}`}
                    </li>
                  ))}
                </ul>
                <p className="text-[12px] font-medium">
                  Total vs rate card: {signedMoney(qs.deltaVsCard)}
                </p>
              </>
            )}
          </div>
        }
      />

      <ConfirmDialog
        open={confirmCard}
        title="Use rate card prices?"
        confirmLabel="Use rate card prices"
        busy={cardPrices.isPending}
        onCancel={() => setConfirmCard(false)}
        onConfirm={() =>
          cardPrices.mutate(undefined, { onSettled: () => setConfirmCard(false) })
        }
        body={
          <div className="flex flex-col gap-2 text-[12px]">
            <p>
              Every {moved.length > 0 ? 'Delivered job' : 'job'} on this invoice is priced from the rate card, as if it had no quote.
              Quoted prices, typed prices and typed rates on those jobs are replaced; added price
              lines are kept.
            </p>
            <p>Jobs the rate card can&apos;t price are skipped and left as they are.</p>
            {moved.length > 0 && (
              <p>
                {moved.length === 1
                  ? '1 job is no longer Delivered and keeps its price.'
                  : `${moved.length} jobs are no longer Delivered and keep their prices.`}
              </p>
            )}
            <p className="text-muted-foreground">
              A quote version can still be picked again on any job afterwards.
            </p>
          </div>
        }
      />

      <BillToModal
        open={billToOpen}
        customerName={inv.client.name}
        override={inv.billToOverride}
        busy={setBillTo.isPending}
        onClose={() => setBillToOpen(false)}
        onSave={(billTo) => setBillTo.mutate(billTo)}
      />

      <SendInvoiceModal
        open={sending}
        inv={inv}
        onClose={() => setSending(false)}
        onSent={(r, to) => {
          setSending(false);
          landed(r, `Invoice ${r.number} sent to ${to.join(', ')}`);
        }}
      />
    </div>
  );
}

/* ----------------------------------------------------------- send invoice */

/** "a@x.com, b@y.com; c@z.com" -> ["a@x.com", "b@y.com", "c@z.com"]. */
function emails(text: string): string[] {
  return text
    .split(/[,;\s]+/)
    .map((e) => e.trim())
    .filter(Boolean);
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/*
 * The send dialog. To is filled from the customer's saved email and can be
 * changed; Cc and a short message are optional. The subject and attachment are
 * shown so nobody has to wonder what the customer will receive. A failure keeps
 * the dialog open with the server's reason — usually something actionable, like
 * "SMTP_PASS must be a Google App Password".
 */
function SendInvoiceModal({
  open,
  inv,
  onClose,
  onSent,
}: {
  open: boolean;
  inv: InvoiceDetailDto;
  onClose: () => void;
  onSent: (r: InvoiceDetailDto, to: string[]) => void;
}) {
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  // Re-seeded every time it opens: a dialog left with last time's addresses is
  // how an invoice goes to the wrong customer.
  useEffect(() => {
    if (!open) return;
    setTo(inv.billTo.email ?? '');
    // The customer's saved Cc list; still editable for this one send.
    setCc((inv.billTo.ccEmails ?? []).join(', '));
    setMessage('');
    setError('');
  }, [open, inv.billTo.email, inv.billTo.ccEmails]);

  const toList = emails(to);
  const ccList = emails(cc);
  const bad = [...toList, ...ccList].filter((e) => !EMAIL.test(e));

  const send = useMutation({
    mutationFn: () =>
      api.sendInvoice(inv.id, {
        to: toList,
        ...(ccList.length ? { cc: ccList } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
      }),
    onSuccess: (r) => onSent(r, toList),
    onError: (e: Error) => setError(e.message),
  });

  const canSend = toList.length > 0 && bad.length === 0 && !send.isPending;

  return (
    <Modal
      open={open}
      title={`Send invoice ${inv.number}`}
      width={560}
      onClose={onClose}
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<Icon name="send" size={14} />}
            disabled={!canSend}
            onClick={() => {
              setError('');
              send.mutate();
            }}
          >
            {send.isPending ? 'Sending…' : 'Send'}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">To</span>
          <Input
            value={to}
            placeholder="customer@example.com"
            onChange={(e) => setTo(e.target.value)}
          />
          {!inv.billTo.email && (
            <span className="text-[11px] text-hint-warning-strong">
              This customer has no main email. Type one, or add it on the Clients page.
            </span>
          )}
        </label>

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Cc (optional)</span>
          <Input
            value={cc}
            placeholder="Separate several with commas"
            onChange={(e) => setCc(e.target.value)}
          />
        </label>

        {bad.length > 0 && (
          <span className="text-[11px] text-destructive">
            Not a valid email: {bad.join(', ')}
          </span>
        )}

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted-foreground">Message (optional)</span>
          <Textarea
            value={message}
            placeholder="Added to the email above the payment details"
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>

        <div className="rounded-md border bg-muted/40 px-3 py-2 text-[11px] text-muted-foreground">
          <div>
            <span className="font-medium text-foreground">Subject:</span> Invoice {inv.number} from
            Innovo Xpress Inc
          </div>
          <div>
            <span className="font-medium text-foreground">Attached:</span> invoice-{inv.number}.pdf
          </div>
        </div>

        {inv.sends.length > 0 && (
          <div className="text-[11px] text-muted-foreground">
            <span className="font-medium text-foreground">Sent before:</span>
            {inv.sends.slice(0, 3).map((s) => (
              <div key={s.id}>
                {businessDate(s.sentAt)} to {s.to.join(', ')}
                {s.cc.length ? ` (cc ${s.cc.join(', ')})` : ''} by {s.sentBy}
              </div>
            ))}
          </div>
        )}

        {error && (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-[12px] text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ----------------------------------------------------------- fragments */

/*
 * What a picked quote version actually did, read from the job as it came back:
 * a version that does not fit the order (another customer or service level) is
 * refused and the card prices the job, so the pick alone cannot say.
 */
function pickQuoteNote(r: InvoiceDetailDto, lineId: string, quoteId: string | null): string {
  const l = r.lines.find((x) => x.id === lineId);
  if (l?.priceSource === 'QUOTE') {
    return l.quote ? `Priced from quote ${l.quote.ref} v${l.quote.version}` : 'Priced from quote';
  }
  if (quoteId) return l?.quoteNote || 'The quote could not be used — priced from the rate card';
  return 'Priced from the rate card';
}

/** "Priced 4 jobs from the rate card · 2 skipped: A (why); B (why)", the first three named. */
function cardPricesNote(r: UseCardPricesDto): string {
  const priced = `Priced ${r.priced} job${r.priced === 1 ? '' : 's'} from the rate card`;
  if (r.skipped.length === 0) return priced;
  const named = r.skipped
    .slice(0, 3)
    .map((s) => `${s.orderNo} (${s.reason})`)
    .join('; ');
  const more = r.skipped.length - 3;
  return `${priced} · ${r.skipped.length} skipped: ${named}${more > 0 ? ` +${more} more` : ''}`;
}

/** Whole days between the two, which is what a payment term is quoted in. */
function termDays(from: string, to: string): number {
  const ms = new Date(to).getTime() - new Date(from).getTime();
  return Math.round(ms / 86_400_000);
}

/** An invoice or due date: a picker while the invoice is editable, plain text once locked. */
function DateField({
  label,
  value,
  editable,
  busy,
  onChange,
}: {
  label: string;
  value: string;
  editable: boolean;
  busy: boolean;
  onChange: (next: string) => void;
}) {
  if (!editable) return <span>{calendarLabel(value)}</span>;
  return (
    <Input
      type="date"
      aria-label={label}
      value={day(value)}
      disabled={busy}
      onChange={(e) => {
        // An empty or half-cleared picker is not a date. Ignore it rather
        // than sending something the server has to reject.
        if (e.target.value) onChange(e.target.value);
      }}
      style={{ width: 150 }}
      inputStyle={{ height: 30, fontSize: 13 }}
    />
  );
}

/** One line of the summary strip's money column. `minus` shows an amount taken off. */
function SumRow({ label, value, minus }: { label: string; value: number; minus?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-0.5">
      <span className="text-muted-foreground">{label}</span>
      <span className={cn(NUM, 'text-foreground')}>
        {minus ? `−${money(value)}` : money(value)}
      </span>
    </div>
  );
}

/** Up to 100, at most two decimals. Empty reads as 0, i.e. no discount. */
const DISCOUNT = /^(\d{1,3}(\.\d{0,2})?|\.\d{1,2})$/;

/*
 * The invoice discount, a percentage off the total after tax. Applied with a
 * button (or Enter) rather than on change: a typed number passes through
 * half-finished states — "1", "12", "12." — that must not each be saved.
 * Disabled once the invoice is approved, like every other edit.
 */
function DiscountField({
  value,
  disabled,
  busy,
  onApply,
}: {
  value: number;
  disabled: boolean;
  busy: boolean;
  onApply: (pct: number) => void;
}) {
  const [draft, setDraft] = useState(value > 0 ? pctLabel(value) : '');
  const text = draft.trim();
  const pct = text === '' ? 0 : Number(text);
  const valid = (text === '' || DISCOUNT.test(text)) && pct >= 0 && pct <= 100;
  const changed = cents(pct) !== cents(value);
  const canApply = !disabled && !busy && valid && changed;
  const apply = () => {
    if (canApply) onApply(Number(pct.toFixed(2)));
  };

  return (
    <div className="mt-2.5 flex items-center justify-between gap-3">
      <label htmlFor="invoice-discount" className="text-muted-foreground">
        Discount %
      </label>
      <span className="flex items-center gap-1.5">
        <Input
          id="invoice-discount"
          type="number"
          inputMode="decimal"
          min={0}
          max={100}
          step={0.01}
          placeholder="0"
          align="right"
          value={draft}
          disabled={disabled || busy}
          aria-invalid={!valid || undefined}
          title={valid ? undefined : 'A percentage from 0 to 100, at most two decimals'}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              apply();
            }
          }}
          style={{ width: 84 }}
          inputStyle={{ height: 30, fontSize: 13 }}
        />
        <Button variant="utility" size="sm" disabled={!canApply} onClick={apply}>
          Apply
        </Button>
      </span>
    </div>
  );
}

/*
 * One job in the list. The row is the control: a click, Enter or Space selects
 * it for the panel. Every cell carries the row's tint rather than the row
 * itself, because the pinned total cell needs a background of its own and a
 * row-level tint would stop at it.
 */
function JobRow({
  line: l,
  showLevy,
  selected,
  onSelect,
}: {
  line: InvoiceLineDto;
  showLevy: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const c = l.consignment;
  const tint = selected ? 'bg-row-selected' : 'group-hover:bg-row-hover';
  // A quoted job's total against what the card would charge; null when the
  // job is not quoted or the card has no price for it.
  const vsCard =
    l.priceSource === 'QUOTE' && l.cardGrandTotal !== null ? l.grandTotal - l.cardGrandTotal : null;
  const moved = movedOffDelivered(l);
  const flagged =
    moved || l.priceSource === 'QUOTE' || l.edited || Boolean(l.quoteNote) || l.cardChanged;

  return (
    <tr
      tabIndex={0}
      aria-selected={selected}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault(); // Space would otherwise scroll the page.
        onSelect();
      }}
      className="group cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
    >
      <td
        className={cn(
          TD,
          'pl-4',
          tint,
          selected && 'shadow-[inset_3px_0_0_var(--color-primary)]',
        )}
      >
        <div className="font-mono font-semibold text-foreground">{c.orderNo}</div>
        {flagged && (
          <div className="mt-[5px] flex gap-[5px]">
            {moved && (
              <Chip
                tone="danger"
                title={`This order is now ${statusLabel(c.status)}. Its price is kept as invoiced.`}
              >
                No longer Delivered
              </Chip>
            )}
            {l.priceSource === 'QUOTE' && <Chip tone="sky">Quote</Chip>}
            {vsCard !== null && (
              <Chip
                tone={diffTone(vsCard)}
                title="This job's total against what the rate card would charge"
              >
                {cents(vsCard) === 0 ? 'same as card' : `${signedMoney(vsCard)} vs card`}
              </Chip>
            )}
            {l.edited && <Chip tone="amber">Edited</Chip>}
            {l.cardChanged && (
              <Chip
                tone="amber"
                title={`The rate card that prices this job is not the one it was priced from.${moved ? '' : ' Reprice to use the current card.'}`}
              >
                Card changed
              </Chip>
            )}
            {l.quoteNote && (
              <Chip tone="amber" title={l.quoteNote}>
                Quote mismatch
              </Chip>
            )}
          </div>
        )}
      </td>
      <td className={cn(TD, tint)}>
        {c.deliveredAt ? (
          <>
            <div>{monthDay(c.deliveredAt)}</div>
            <div className="mt-0.5 text-[12px] text-muted-foreground">
              {businessClock(c.deliveredAt)}
            </div>
          </>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className={cn(TD, tint)}>
        <div className="max-w-[200px] truncate font-semibold" title={c.receiver.name}>
          {c.receiver.name}
        </div>
        <div className="mt-0.5 text-[12px] text-muted-foreground">{c.receiver.city}</div>
      </td>
      <td className={cn(TD, tint)}>
        {c.serviceLevel ? (
          <Chip tone="level">{c.serviceLevel.name}</Chip>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className={cn(TD, RIGHT, tint)}>{c.qty}</td>
      <td className={cn(TD, RIGHT, WIDE, tint)}>{fig(l.baseAmount)}</td>
      <td className={cn(TD, RIGHT, WIDE, tint)}>{fig(l.serviceAmount)}</td>
      {showLevy && <td className={cn(TD, RIGHT, WIDE, tint)}>{fig(l.levyAmount)}</td>}
      <td className={cn(TD, RIGHT, WIDE, tint)}>{fig(l.taxAmount)}</td>
      <td
        className={cn(
          TD,
          RIGHT,
          PIN,
          'pr-4 font-bold',
          selected ? 'bg-row-selected' : 'bg-card group-hover:bg-row-hover',
        )}
      >
        {fig(l.grandTotal)}
      </td>
    </tr>
  );
}

/** The same picker the creation flow uses, limited to this customer. */
function AddJobsModal({
  open,
  invoiceId,
  clientId,
  busy,
  onClose,
  onAdd,
}: {
  open: boolean;
  invoiceId: string;
  clientId: string;
  busy: boolean;
  onClose: () => void;
  onAdd: (ids: string[]) => void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  /*
   * Wide by default, and changeable.
   *
   * This used to be a hard-coded 90 days, which meant a job delivered 91 days
   * ago looked exactly like a job that did not exist — and the difference is
   * revenue. "All time" is the floor now, so an empty list is empty for a
   * reason you can check rather than one you have to guess.
   */
  const [range, setRange] = useState<RangeKey>('all');
  const [custom, setCustom] = useState(rangeFor('last30'));
  /*
   * When this opening of the dialog began; the rolling presets are measured
   * from it. Recomputing them on every render gave 'last24' a new millisecond
   * timestamp — so a new query key — each render, and a fetch that never
   * settled. Null while closed, so a reopening never queries last time's window.
   */
  const [openedAt, setOpenedAt] = useState<number | null>(null);

  // Listing is free; pricing a job is a paid lookup, so only ticked jobs are
  // priced — at this invoice's own tax rate.
  const pricing = useJobPricing({ clientId, invoiceId, picked, setPicked, enabled: open });
  const resetPricing = pricing.reset;

  // A clean start on every opening. The modal stays mounted, so last time's
  // ticks used to survive a successful add and resubmit jobs already on the
  // invoice — and a rate card may have changed since last time's prices.
  useEffect(() => {
    if (!open) {
      setOpenedAt(null);
      return;
    }
    setPicked(new Set());
    resetPricing();
    setOpenedAt(Date.now());
  }, [open, resetPricing]);

  const dates = useMemo(
    () => (range === 'custom' ? { from: custom.from, to: custom.to } : rangeFor(range)),
    [range, custom.from, custom.to, openedAt],
  );

  const rangeError =
    range !== 'custom'
      ? null
      : !custom.from || !custom.to
        ? 'Pick a start and an end date.'
        : custom.from > custom.to
          ? 'The start date must not be after the end date.'
          : null;

  /*
   * Keyed to this opening and never fresh from cache. The modal stays mounted,
   * and "all time" gives the same dates on every opening that day, so a shared
   * key used to paint last opening's list — often "no jobs" — while the real
   * one loaded behind it. A new key per opening means a real loading state.
   */
  const candidates = useQuery({
    queryKey: ['invoiceCandidates', clientId, dates.from, dates.to, openedAt],
    queryFn: () => api.invoiceCandidates({ clientId, from: dates.from, to: dates.to }),
    enabled: open && openedAt !== null && !rangeError,
    staleTime: 0,
    retry: 1,
  });
  // Never claim "no jobs" from a list that is being replaced.
  const loadingList =
    candidates.isPending || (candidates.isFetching && !candidates.data?.jobs.length);
  const refreshing = candidates.isFetching && !loadingList;

  // Ticks only ever name listed jobs: one that left the list (billed elsewhere,
  // or refused by the server and refetched) must not be priced, counted or sent.
  useEffect(() => {
    const listed = candidates.data?.jobs;
    if (!listed) return;
    const ids = new Set(listed.map((j) => j.consignmentId));
    setPicked((prev) => {
      const next = new Set([...prev].filter((id) => ids.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [candidates.data]);

  const jobs = candidates.data?.jobs ?? [];
  const knownBad = (id: string) =>
    pricing.prices.get(id)?.ok === false || pricing.unavailable.has(id);
  const selectable = jobs.filter((j) => !knownBad(j.consignmentId));
  const allTicked =
    selectable.length > 0 && selectable.every((j) => picked.has(j.consignmentId));
  const toAdd = jobs.filter((j) => picked.has(j.consignmentId)).map((j) => j.consignmentId);
  // Ticked but not priced yet — including the debounce before a batch is sent.
  const waiting = [...picked].filter(
    (id) => !pricing.prices.has(id) && !pricing.failed.has(id) && !pricing.unavailable.has(id),
  ).length;

  const tick = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Modal
      open={open}
      title="Add jobs to this invoice"
      width={720}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="font-mono text-[11px] text-muted-foreground">
              {picked.size} selected · {money(pricing.total)}
              {waiting > 0 ? ` · pricing ${waiting}…` : ''}
            </span>
            {pricing.error && (
              <span className="flex items-center gap-2 text-[11px] text-destructive">
                <span className="min-w-0 truncate">{pricing.error}</span>
                <Button variant="ghost" size="sm" onClick={() => pricing.retry()}>
                  Retry
                </Button>
              </span>
            )}
          </div>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              // Only once every ticked job has a price: the server refuses the
              // whole batch if any one of them cannot be billed.
              disabled={busy || toAdd.length === 0 || !pricing.ready}
              onClick={() => onAdd(toAdd)}
            >
              Add {toAdd.length} job{toAdd.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 py-3 sm:p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              Delivered
            </span>
            <Select
              value={range}
              onChange={(e) => {
                setRange(e.target.value as RangeKey);
                setPicked(new Set());
              }}
              options={RANGES.map((r) => ({ value: r.value, label: r.label }))}
              style={{ width: 170 }}
            />
          </label>

          {range === 'custom' && (
            <>
              <Input
                type="date"
                value={custom.from}
                onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                style={{ width: 150 }}
              />
              <Input
                type="date"
                value={custom.to}
                onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                style={{ width: 150 }}
              />
            </>
          )}

          {!rangeError && !candidates.isError && (
            <span className="pb-2 font-mono text-[10px] text-muted-foreground">
              {candidates.data && !loadingList ? `${jobs.length} available` : '…'}
              {refreshing ? ' · Refreshing…' : ''}
            </span>
          )}
        </div>

        {rangeError ? (
          <p className="py-6 text-center text-[12px] text-destructive">{rangeError}</p>
        ) : candidates.isError ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center text-[12px] text-destructive">
            <span>Could not load the jobs: {candidates.error.message}</span>
            <Button variant="utility" size="sm" onClick={() => void candidates.refetch()}>
              Retry
            </Button>
          </div>
        ) : loadingList ? (
          <p className="py-6 text-center text-[12px] text-muted-foreground">Loading jobs…</p>
        ) : jobs.length === 0 ? (
          <p className="py-6 text-center text-[12px] text-muted-foreground">
            No delivered, uninvoiced jobs for this customer in that range. A job already on
            another invoice will not appear here whatever range you pick.
          </p>
        ) : (
          <>
            {candidates.data?.truncated && (
              <p className="text-[11px] text-muted-foreground">
                Showing the oldest {candidates.data.limit} jobs — narrow the dates to see the rest.
              </p>
            )}
            <div className="max-h-[360px] overflow-auto rounded-md border">
              <label className="sticky top-0 z-10 flex items-center gap-2 border-b bg-muted px-3 py-2.5 text-[11px] text-muted-foreground sm:py-2">
                <Checkbox
                  checked={allTicked}
                  disabled={selectable.length === 0}
                  onChange={() =>
                    setPicked(
                      allTicked ? new Set() : new Set(selectable.map((j) => j.consignmentId)),
                    )
                  }
                />
                Select all {selectable.length}
              </label>
              {jobs.map((j) => {
                const id = j.consignmentId;
                const priced = pricing.prices.get(id);
                const gone = pricing.unavailable.has(id);
                const ticked = picked.has(id);
                return (
                  <div
                    key={id}
                    className="grid min-w-[540px] grid-cols-[28px_110px_90px_1fr_90px] items-center gap-2 border-b px-3 py-2 text-[11px] last:border-b-0"
                  >
                    <Checkbox
                      checked={ticked}
                      disabled={priced?.ok === false || gone}
                      onChange={(e) => tick(id, e.target.checked)}
                    />
                    <span className="font-mono font-medium">{j.orderNo}</span>
                    <span className="font-mono text-muted-foreground">
                      {momentDay(j.deliveredAt)}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate">
                        {j.receiverName}{' '}
                        <span className="text-muted-foreground">{j.receiverCity}</span>
                        {priced?.ok &&
                          (priced.rateCard ? (
                            <span
                              className="ml-2 text-[10px] text-muted-foreground"
                              title={`Priced from ${priced.rateCard.name}`}
                            >
                              {priced.rateCard.name}
                            </span>
                          ) : (
                            priced.rateCardId === null && (
                              // Goes on at $0 to be priced by hand; say so beside the $0.
                              <span className="ml-2 rounded bg-tag-attention px-1.5 py-0.5 text-[10px] font-medium text-tag-attention-text">
                                No rate card
                              </span>
                            )
                          ))}
                      </span>
                      {gone ? (
                        <span className="block text-[10px] text-muted-foreground">
                          No longer available to invoice
                        </span>
                      ) : priced && !priced.ok ? (
                        priced.problem && (
                          <span className="block text-[10px] text-hint-warning-strong">{priced.problem}</span>
                        )
                      ) : priced?.ok && priced.warnings.length > 0 ? (
                        <span className="block text-[10px] text-hint-warning-strong">
                          {priced.warnings.join(' · ')}
                        </span>
                      ) : null}
                      {/* Once priced, the server's figures; until then the two
                          stops as listed, with free and charged left off. */}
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
                    <span className="text-right font-mono">
                      {gone ? (
                        <span className="text-muted-foreground">Gone</span>
                      ) : priced?.ok ? (
                        <span className="font-semibold">{money(priced.grandTotal)}</span>
                      ) : priced ? (
                        '—'
                      ) : ticked && !pricing.failed.has(id) ? (
                        <span className="text-muted-foreground">Pricing…</span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
