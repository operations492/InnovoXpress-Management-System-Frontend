import { useId, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Icon, type IconName } from '@/ui';
import { cn } from '@/lib/utils';
import { useAuth } from '@/state/AuthProvider';
import { api, type EditInvoiceLinePayload, type InvoiceLineDto } from '@/lib/api';
import { statusLabel } from '@/domain/status';
import { Chip, CountChip } from './invoice-panel/invoiceUi';
import { PriceTab } from './invoice-panel/PriceTab';
import { JobDetailsTab } from './invoice-panel/JobDetailsTab';
import { PriceHistoryTab } from './invoice-panel/PriceHistoryTab';
import { RateCardDialog } from './rateCard/RateCardDialog';
import { movedOffDelivered } from '../movedOffDelivered';

/*
 * One job on an invoice, as the right-hand pane.
 *
 * This file is the frame: the job's heading with the actions that act on the
 * whole job (Reprice, Remove, which quote prices it), then three tabs — the
 * price itself, the job it was charged for, and how the price got there. Each
 * tab lives in `invoice-panel/` and is rendered only while it is open —
 * except Price, which is hidden rather than unmounted so unsaved edits survive.
 *
 * The page's <aside> supplies the card, the sticky position and the height;
 * this fills it, with the tab body as the part that scrolls.
 */

const money = (n: number) => `$${n.toFixed(2)}`;

type PriceSide = 'CARD' | 'QUOTE';
type TabId = 'price' | 'job' | 'history';

/** The value the version picker uses for "the rate card, no quote". */
const CARD_ONLY = '__card__';

type QuoteVersions = Awaited<ReturnType<typeof api.getOrderQuotes>>['versions'];

export interface InvoicePricePanelProps {
  /** The invoice this job is on: the price history is read through it. */
  invoiceId: string;
  line: InvoiceLineDto;
  /** False once the invoice is approved: everything goes read-only. */
  editable: boolean;
  busy: boolean;
  onSave: (body: EditInvoiceLinePayload) => void;
  onReprice: () => void;
  onRemove: () => void;
  /** Charge one row of a quoted job from the rate card or the quote (admins only). */
  onSwitchSource: (key: string, source: PriceSide) => void;
  /**
   * Price the whole job from one saved version of its quote, or from the
   * rate card only when `null` (admins only).
   */
  onPickQuote: (quoteId: string | null) => void;
  /** Absent when the invoice is closed — jobs may not leave a closed invoice. */
  canRemove: boolean;
}

export function InvoicePricePanel({
  invoiceId,
  line,
  editable,
  busy,
  onSave,
  onReprice,
  onRemove,
  onSwitchSource,
  onPickQuote,
  canRemove,
}: InvoicePricePanelProps) {
  const { user } = useAuth();
  const uid = useId();
  const qc = useQueryClient();
  // Kept across jobs, so someone checking one tab on job after job stays on it.
  const [tab, setTab] = useState<TabId>('price');
  const [cardOpen, setCardOpen] = useState(false);

  /*
   * The card may have been edited in the dialog. Whether that moved it away
   * from what priced this job (`cardChanged`) is the server's to say, so the
   * invoice is read again rather than guessed at here.
   */
  const closeCard = () => {
    setCardOpen(false);
    void qc.invalidateQueries({ queryKey: ['invoice', invoiceId] });
  };

  const quoted = line.priceSource === 'QUOTE';
  const quoteLabel = line.quote
    ? `Priced from quote ${line.quote.ref} v${line.quote.version} · ${line.quote.createdBy}`
    : 'Priced from quote';
  /*
   * A history worth reading exists only where a quote is, or was, involved:
   * priced from one, has one on file, or was switched to the card or to a
   * particular version by hand. A plain card-priced job has nothing to show.
   */
  const hasHistory =
    quoted || line.quote !== null || line.cardOnly || line.pickedQuoteId !== null;
  // A job with no history falls back to the price rather than an empty tab.
  const active: TabId = tab === 'history' && !hasHistory ? 'price' : tab;

  /*
   * Choosing the card or the quoted price is the admin's call (operators do
   * not handle invoices). Operators still see both prices and the reasons.
   * The server enforces the same rule; this only decides what is offered.
   */
  const isAdmin = user.role === 'admin';

  /*
   * Which saved version of the quote prices the job — or none, the rate card
   * only — is the admin's call as well. Asked for every job, not only quoted
   * ones: a job switched to the card alone has to be able to come back.
   */
  const quotes = useQuery({
    queryKey: ['consignment-quotes', line.consignment.id],
    queryFn: () => api.getOrderQuotes(line.consignment.id),
    enabled: isAdmin && editable,
  });
  const versions: QuoteVersions = quotes.data?.versions ?? [];
  const canPick = isAdmin && editable && versions.length > 0;

  /*
   * Dispatch may move an order back, or fail or cancel it, after it was
   * invoiced. The job stays here at the price it had: Reprice and both ways of
   * switching between the card and the quote are off, and the reason is said.
   */
  const moved = movedOffDelivered(line);
  const movedReason = `${line.consignment.orderNo} is no longer Delivered. Its price is kept as invoiced.`;

  // Fetched only once the tab is first opened: most jobs are opened to read a
  // price, not to audit how it got there. After that it stays live, so a
  // price change refetches it and the tab's count keeps up.
  const priceLog = useQuery({
    queryKey: ['invoice-line-price-log', invoiceId, line.id],
    queryFn: () => api.invoiceLinePriceLog(invoiceId, line.id),
    enabled: (q) => hasHistory && (active === 'history' || q.state.data !== undefined),
  });

  const tabs: Array<{ id: TabId; label: string; icon: IconName }> = [
    { id: 'price', label: 'Price', icon: 'receipt' },
    { id: 'job', label: 'Job details', icon: 'truck' },
    ...(hasHistory ? [{ id: 'history' as const, label: 'Price history', icon: 'clock' as const }] : []),
  ];
  const tabId = (id: TabId) => `${uid}-tab-${id}`;
  const panelId = `${uid}-panel`;

  // Arrow keys move between tabs, as a tablist is expected to behave; only
  // the open tab sits in the page's Tab order.
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = tabs.findIndex((t) => t.id === active);
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight'
        ? (i === last ? 0 : i + 1)
        : e.key === 'ArrowLeft'
          ? (i === 0 ? last : i - 1)
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    setTab(tabs[next].id);
    document.getElementById(tabId(tabs[next].id))?.focus();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* ------------------------------------------------------- heading */}
      {/*
        Reprice and Remove live here, beside the order number, rather than
        under the prices. Buried at the foot of a scrolling pane they were, in
        practice, not found at all — and "take this job off the invoice" is an
        action someone reaches for while looking at the job, not after reading
        its arithmetic.
      */}
      <div className="shrink-0 border-b border-border px-[18px] pb-3 pt-4">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="truncate font-mono text-[16px] font-semibold text-foreground">
              {line.consignment.orderNo}
            </span>
            {moved && <Chip tone="danger">No longer Delivered</Chip>}
            {line.rateCard && line.rateCardPriced !== false ? (
              // The card recorded for the job opens on click, blue when it priced the job and amber when it priced nothing, so the missing rate can be added there.
              <button
                type="button"
                title="Open this rate card"
                onClick={() => setCardOpen(true)}
                className="min-w-0 max-w-full rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Chip tone="level" className="min-w-0 max-w-full cursor-pointer hover:brightness-95">
                  <Icon name="receipt" size={12} className="shrink-0" />
                  <span className="truncate">{`Rate card: ${line.rateCard.name}`}</span>
                </Chip>
              </button>
            ) : line.rateCard && line.rateCardPriced === false ? (
              <button
                type="button"
                title={`Open the ${line.rateCard.name} rate card to add the missing price`}
                onClick={() => setCardOpen(true)}
                className="min-w-0 max-w-full rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <Chip tone="amber" className="min-w-0 max-w-full cursor-pointer hover:brightness-95">
                  <span className="truncate">
                    {`No card price · ${line.rateCardProblem ?? `${line.rateCard.name} has no price for this job`}`}
                  </span>
                </Chip>
              </button>
            ) : (
              <Chip
                tone="amber"
                title={
                  quoted
                    ? 'This customer had no active rate card for this job, so it is charged from its quote.'
                    : "This customer had no active rate card. Enter this job's prices by hand; the invoice cannot be approved while it is $0."
                }
              >
                No rate card
              </Chip>
            )}
            {line.edited && <Chip tone="amber">Edited</Chip>}
          </div>

          {editable && (
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="utility"
                size="sm"
                disabled={busy || moved}
                title={moved ? movedReason : undefined}
                leadingIcon={<Icon name="refresh" size={13} />}
                onClick={onReprice}
              >
                Reprice
              </Button>
              {/* Disabled with its reason rather than missing: a control that
                  is simply absent reads as a bug, not as a rule. */}
              <Button
                variant="danger"
                size="sm"
                disabled={busy || !canRemove}
                title={canRemove ? 'Remove from invoice' : 'Re-open the invoice to remove jobs'}
                leadingIcon={<Icon name="trash" size={13} />}
                onClick={onRemove}
              >
                Remove
              </Button>
            </div>
          )}
        </div>

        <p className="mt-[5px] truncate text-[12.5px] text-muted-foreground">
          <span className="font-semibold text-body">{line.consignment.receiver.name}</span>
          {' · '}
          {line.consignment.receiver.city}
        </p>

        {/* In words as well as on the buttons: a disabled control's title
            never reaches keyboard and touch users. */}
        {moved && (
          <p className="mt-2.5 flex items-start gap-1.5 rounded-md border border-notice-warning-line bg-notice-warning px-2.5 py-1.5 text-[12px] text-notice-warning-text">
            <Icon name="note" size={13} className="mt-px shrink-0" />
            <span>
              {`This order is now ${statusLabel(line.consignment.status)}, no longer Delivered. Its price is kept as invoiced`}
              {editable ? ', so Reprice and the card and quote switches are off.' : '.'}
            </span>
          </p>
        )}

        {/* Said, never acted on: keeping the price already charged is as
            valid a choice as repricing, so Reprice stays the user's call. */}
        {line.cardChanged && (
          <p className="mt-2.5 flex items-start gap-1.5 rounded-md border border-notice-warning-line bg-notice-warning px-2.5 py-1.5 text-[12px] text-notice-warning-text">
            <Icon name="refresh" size={13} className="mt-px shrink-0" />
            <span>
              The rate card changed after this job was priced.
              {!moved && ' Reprice to use the new prices, or keep the current price.'}
            </span>
          </p>
        )}

        {(quoted || canPick) && (
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            {quoted && (
              // Shrinks to an ellipsis in a narrow pane; the title keeps the whole line.
              <Chip tone="sky" title={quoteLabel} className="min-w-0 max-w-full">
                <Icon name="note" size={12} className="shrink-0" />
                <span className="truncate">{quoteLabel}</span>
              </Chip>
            )}
            {canPick && (
              <QuotePicker
                line={line}
                versions={versions}
                busy={busy}
                refused={moved ? movedReason : undefined}
                onPick={onPickQuote}
              />
            )}
          </div>
        )}

        {/* The quote was for another customer or service level, so the card
            priced this job. Said here because the job otherwise looks normal. */}
        {line.quoteNote && (
          <p className="mt-2.5 rounded-md border border-notice-warning-line bg-notice-warning px-2.5 py-1.5 text-[12px] text-notice-warning-text">
            {line.quoteNote}
          </p>
        )}

        {!editable && (
          <p className="mt-2 text-[12px] text-muted-foreground">
            Approved and locked — un-approve to change anything.
          </p>
        )}
        {/* Said in words, not only in the disabled Remove button's tooltip,
            which keyboard and touch users never see. */}
        {editable && !canRemove && (
          <p className="mt-2 text-[12px] text-muted-foreground">
            Closed — re-open the invoice to remove jobs.
          </p>
        )}
      </div>

      {/* ---------------------------------------------------------- tabs */}
      <div role="tablist" aria-label="Job" className="flex shrink-0 gap-0.5 border-b border-border px-3.5">
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <button
              key={t.id}
              id={tabId(t.id)}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={panelId}
              tabIndex={on ? 0 : -1}
              onClick={() => setTab(t.id)}
              onKeyDown={onTabKey}
              className={cn(
                '-mb-px flex items-center gap-1.5 border-b-2 px-2.5 pb-2.5 pt-[11px] text-[13px] font-semibold transition-colors',
                on
                  ? 'border-primary text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              <Icon name={t.icon} size={14} />
              {t.label}
              {t.id === 'history' && priceLog.data && <CountChip>{priceLog.data.length}</CountChip>}
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={panelId}
        aria-labelledby={tabId(active)}
        className="flex min-h-0 flex-1 flex-col"
      >
        {/* Kept mounted and only hidden: its unsaved edits live in its own
            state, and a look at the job details must not throw them away. The
            attribute rather than a class, so assistive tech skips it too
            (Tailwind's preflight makes [hidden] beat the flex below). */}
        <div className="flex min-h-0 flex-1 flex-col" hidden={active !== 'price'}>
          <PriceTab
            invoiceId={invoiceId}
            line={line}
            editable={editable}
            busy={busy}
            // Without the switch each row says in words where its price comes from.
            isAdmin={isAdmin && !moved}
            onSave={onSave}
            onSwitchSource={onSwitchSource}
          />
        </div>
        {active === 'job' && <JobDetailsTab line={line} />}
        {active === 'history' && (
          <PriceHistoryTab
            rows={priceLog.data}
            loading={priceLog.isPending && priceLog.fetchStatus !== 'idle'}
            error={priceLog.error}
          />
        )}
      </div>

      {cardOpen && line.rateCard && (
        <RateCardDialog key={line.rateCard.id} cardId={line.rateCard.id} onClose={closeCard} />
      )}
    </div>
  );
}

/* ----------------------------------------------------------- fragments */

/*
 * Which saved version of the job's quote prices it, or the rate card alone.
 *
 * A native select rather than `@/ui`'s Select: that one cannot disable a
 * single option, and the rate card has to be refused — not quietly ignored —
 * when it has no price for this job.
 */
function QuotePicker({
  line,
  versions,
  busy,
  refused,
  onPick,
}: {
  line: InvoiceLineDto;
  versions: QuoteVersions;
  busy: boolean;
  /** Why this job may not be priced again; the picker is then disabled. */
  refused?: string;
  onPick: (quoteId: string | null) => void;
}) {
  const id = useId();
  const noCard = line.priceSource === 'QUOTE' && line.cardGrandTotal === null;
  // What actually priced the job. A quote that did not match the order (the
  // card priced it, `quoteNote` says why) is not the chosen version.
  const inUse = line.priceSource === 'QUOTE' ? line.quote : null;
  const value = inUse ? inUse.id : CARD_ONLY;
  // The version charged is always offered, even if the list has not caught up with it.
  const unlisted = inUse ? !versions.some((v) => v.id === inUse.id) : false;

  return (
    <span className="flex items-center gap-1.5">
      <label htmlFor={id} className="text-[11px] text-muted-foreground">
        Priced from
      </label>
      <select
        id={id}
        value={value}
        disabled={busy || refused !== undefined}
        title={refused}
        onChange={(e) => onPick(e.target.value === CARD_ONLY ? null : e.target.value)}
        className="h-7 min-w-0 rounded-md border border-input bg-card px-2 text-[12px] text-foreground shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
      >
        <option value={CARD_ONLY} disabled={noCard}>
          {noCard ? 'Rate card price — no card price' : 'Rate card price'}
        </option>
        {versions.map((v) => (
          <option key={v.id} value={v.id}>
            {`${v.ref} v${v.version}${v.isCurrent ? ' · current' : ''} · ${money(v.total)}`}
          </option>
        ))}
        {unlisted && inUse && (
          <option value={inUse.id}>{`${inUse.ref} v${inUse.version}`}</option>
        )}
      </select>
    </span>
  );
}
