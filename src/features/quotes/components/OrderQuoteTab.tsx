/*
 * The order window's "Quoted price" tab — create (NewConsignmentCard) and edit
 * (TaskCardModal).
 *
 * The quote's inputs are the order form itself; the parent owns them and the
 * `useQuoteDraft` state, and decides when the quote is saved (with the order).
 * This tab only shows: the editor, and in edit mode what is already saved for
 * the order — the current version, whether the order moved away from it, older
 * versions and the price log. Once the driver is on the way the order's quotes
 * are locked and only the saved one is shown.
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card } from '@/ui';
import { api, type OrderQuotesDto, type QuoteCalcDto } from '@/lib/api';
import type { UseQuoteDraft } from '../useQuoteDraft';
import { sameMoney, type QuoteHandoff } from '../quoteDraft';
import { money, when, who } from '../format';
import { QuoteEditor, QuoteNote } from './QuoteEditor';
import { SavedQuoteView } from './SavedQuoteView';
import { QuoteVersionsList } from './QuoteVersionsList';
import { PriceLogList } from './PriceLogList';

const AFTER_HOURS_TIMES_HINT = 'Set the pickup-after and deliver-by times on the Order tab.';

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * The price a caller was told in Quick quote no longer matches what the order
 * prices at. Shown on both tabs, so the operator sees it before saving.
 */
export function HandoffBanner({ handoff, calc }: { handoff?: QuoteHandoff | null; calc: QuoteCalcDto | null }) {
  if (!handoff || !calc || sameMoney(calc.final.total, handoff.quotedTotal)) return null;
  return (
    <QuoteNote tone="warning">
      Caller was quoted {money(handoff.quotedTotal)}
      {handoff.quoteRef ? ` (${handoff.quoteRef})` : ''} — this now prices {money(calc.final.total)}.
    </QuoteNote>
  );
}

export interface OrderQuoteTabProps {
  mode: 'create' | 'edit';
  consignmentId?: string;
  quote: UseQuoteDraft;
  orderQuotes?: OrderQuotesDto | null;
  /** Edit mode: the order-quotes query's state. */
  orderQuotesStatus?: 'pending' | 'error' | 'success';
  orderQuotesError?: string | null;
  handoff?: QuoteHandoff | null;
}

export function OrderQuoteTab({
  mode,
  quote,
  orderQuotes = null,
  orderQuotesStatus = 'pending',
  orderQuotesError = null,
  handoff = null,
}: OrderQuoteTabProps) {
  const [showSaved, setShowSaved] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const current = orderQuotes?.current ?? null;
  // Picking the current version just highlights it; only an old one is fetched.
  const oldId = selectedId !== null && selectedId !== current?.id ? selectedId : null;
  const oldQuote = useQuery({
    queryKey: ['quote', oldId ?? ''],
    queryFn: () => api.getQuote(oldId!),
    enabled: mode === 'edit' && oldId !== null,
  });

  const banner = <HandoffBanner handoff={handoff} calc={quote.calc} />;
  const editor = <QuoteEditor quote={quote} afterHoursTimesHint={AFTER_HOURS_TIMES_HINT} />;

  if (mode === 'create') {
    return (
      <div className="flex flex-col gap-3">
        {banner}
        {editor}
      </div>
    );
  }

  if (orderQuotesStatus === 'pending') {
    return <p className="text-sm text-muted-foreground">Loading quote…</p>;
  }
  if (orderQuotesStatus === 'error' || !orderQuotes) {
    return (
      <p className="text-sm text-destructive">Couldn't load this order's quotes: {orderQuotesError ?? 'Unknown error'}</p>
    );
  }

  const data = orderQuotes;

  return (
    <div className="flex flex-col gap-4">
      {banner}

      {data.locked ? (
        <>
          <QuoteNote tone="info">Quotes are locked. They can be changed only while the order is Unassigned or Assigned.</QuoteNote>
          {current ? (
            <SavedQuoteView quote={current} />
          ) : (
            <p className="text-sm text-muted-foreground">No saved quote for this order.</p>
          )}
        </>
      ) : (
        <>
          {current && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  Saved quote {current.ref} v{current.version} · {money(current.final.total)} · {who(current.createdBy)} ·{' '}
                  {when(current.createdAt)}
                </span>
                <Button type="button" variant="ghost" size="sm" onClick={() => setShowSaved((s) => !s)}>
                  {showSaved ? 'Hide saved quote' : 'Show saved quote'}
                </Button>
              </div>
              {showSaved && <SavedQuoteView quote={current} />}
            </div>
          )}
          {data.changedSinceQuote.length > 0 && (
            <QuoteNote tone="warning">
              Order changed since quote: {data.changedSinceQuote.join(', ')}. Recalculate and save a new version.
            </QuoteNote>
          )}
          {editor}
        </>
      )}

      {data.versions.length > 0 && (
        <Card title="Versions">
          <QuoteVersionsList
            versions={data.versions}
            selectedId={oldId ?? current?.id ?? null}
            onSelect={(id) => setSelectedId(id === current?.id ? null : id)}
          />
        </Card>
      )}

      {oldId !== null && (
        <div className="border-t pt-4">
          {oldQuote.isPending ? (
            <p className="text-sm text-muted-foreground">Loading quote…</p>
          ) : oldQuote.isError ? (
            <p className="text-sm text-destructive">Couldn't load this quote: {messageOf(oldQuote.error)}</p>
          ) : (
            <SavedQuoteView quote={oldQuote.data.quote} />
          )}
        </div>
      )}

      <Card title="Price log">
        <PriceLogList rows={data.priceLog} limit={10} />
      </Card>
    </div>
  );
}
