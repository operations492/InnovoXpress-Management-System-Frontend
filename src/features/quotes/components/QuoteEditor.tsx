/*
 * The quote editor — the right-hand half of Quick quote and the "Quoted price"
 * tab of the order windows. It renders one UseQuoteDraft: the card match, the
 * distance, every value (editable, with a reason where it differs from the
 * card), the additional services, the After Hour choice, and the rate-card vs
 * this-quote totals. It owns no state of its own beyond a half-typed number.
 *
 * Small pieces used by SavedQuoteView too (match line, totals, notes) are
 * exported from here so the two views cannot drift apart.
 */
import { useState, type ReactNode } from 'react';
import { Badge, Button, Card, DataTable, Icon, Input, Switch, type ColumnDef } from '@/ui';
import type { QuoteMatchDto, QuoteServiceDto, QuoteTotalsDto, ServiceCardSource } from '@/lib/api';
import {
  AFTER_HOURS_KEY,
  DISCOUNT_KEY,
  PRECISION,
  VALUE_FIELDS,
  VALUE_LABELS,
  sameMoney,
  sameValue,
  serviceKey,
  type ValueField,
} from '../quoteDraft';
import { formatKm, formatValue, money, signedMoney } from '../format';
import type { UseQuoteDraft } from '../useQuoteDraft';

/* ------------------------------------------------------------ shared pieces */

type NoteTone = 'muted' | 'warning' | 'danger' | 'info';
const NOTE_CLASS: Record<NoteTone, string> = {
  muted: 'border-border bg-muted/50 text-muted-foreground',
  warning:
    'border-notice-warning-line-strong/70 bg-notice-warning text-notice-warning-text-strong',
  danger: 'border-destructive/40 bg-destructive/5 text-destructive',
  info: 'border-notice-info-line/70 bg-notice-info text-notice-info-text',
};

/** A boxed note. */
export function QuoteNote({ tone, icon, children }: { tone: NoteTone; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${NOTE_CLASS[tone]}`}>
      {icon && <span className="mt-0.5 shrink-0">{icon}</span>}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const SOURCE_LABEL: Record<ServiceCardSource, string> = { CARD: 'card', STANDARD: 'standard', NONE: 'no price' };

/** `$5.00` + where that price came from. */
export function CardPrice({ s }: { s: Pick<QuoteServiceDto, 'cardPrice' | 'cardSource'> }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="tabular-nums">{money(s.cardPrice)}</span>
      <Badge tone={s.cardSource === 'NONE' ? 'warning' : 'neutral'}>{SOURCE_LABEL[s.cardSource]}</Badge>
    </span>
  );
}

/** MATCHED → the card, zone and day; NO_MATCH → why not. */
export function MatchLine({ match, editable }: { match: QuoteMatchDto; editable: boolean }) {
  if (match.status === 'MATCHED') {
    const via = match.zone?.via === 'FSA' ? ' (by FSA)' : '';
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Badge tone="accent">Rate card</Badge>
        <span>
          {match.card?.name ?? '—'} · zone {match.zone?.name ?? '—'}
          {via} · priced for {match.pricedOn}
        </span>
      </div>
    );
  }
  return (
    <QuoteNote tone="warning" icon={<Icon name="note" size={14} />}>
      <div className="font-medium">{match.message}</div>
      {editable && (
        <div className="mt-0.5 text-xs">
          Type the five carriage values below. Levy starts at 0%. Services are at standard price.
        </div>
      )}
    </QuoteNote>
  );
}

/**
 * One column of totals: lines, Sub total, tax, Total. A discount (this quote
 * only, taken off after tax) adds "Total before discount" and the discount row
 * before Total, which is then the discounted figure.
 */
export function TotalsColumn({
  title,
  totals,
  chip,
  discountReason,
}: {
  title: string;
  totals: QuoteTotalsDto;
  chip?: string | null;
  discountReason?: string;
}) {
  const body = totals.lines.filter((l) => l.kind !== 'TAX');
  const tax = totals.lines.filter((l) => l.kind === 'TAX');
  const discount = totals.discountAmount ?? 0;
  const discountPct = Number((totals.discountPct ?? 0).toFixed(2));
  return (
    <div className="min-w-0 flex-1 rounded-md border p-3" data-testid={`totals-${title}`}>
      <div className="mb-2 font-mono text-xs uppercase tracking-wide text-muted-foreground">{title}</div>
      <ul className="flex flex-col gap-1.5 text-sm">
        {body.map((l) => (
          <li key={l.key} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div>{l.label}</div>
              {l.detail && <div className="text-xs text-muted-foreground">{l.detail}</div>}
            </div>
            <span className="shrink-0 tabular-nums">{money(l.amount)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-3 border-t pt-1.5">
          <span>Sub total</span>
          <span className="tabular-nums">{money(totals.subTotal)}</span>
        </li>
        {tax.map((l) => (
          <li key={l.key} className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div>{l.label}</div>
              {l.detail && <div className="text-xs text-muted-foreground">{l.detail}</div>}
            </div>
            <span className="shrink-0 tabular-nums">{money(l.amount)}</span>
          </li>
        ))}
        {discount > 0 && (
          <>
            <li className="flex justify-between gap-3 border-t pt-1.5">
              <span>Total before discount</span>
              <span className="tabular-nums">{money(totals.totalBeforeDiscount ?? totals.total + discount)}</span>
            </li>
            <li className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div>Discount ({discountPct}%)</div>
                {discountReason && <div className="text-xs text-muted-foreground">{discountReason}</div>}
              </div>
              <span className="shrink-0 tabular-nums">−{money(discount)}</span>
            </li>
          </>
        )}
        <li className="flex items-center justify-between gap-3 border-t pt-1.5 font-semibold">
          <span>Total</span>
          <span className="flex items-center gap-2">
            {chip && <Badge tone="info">{chip}</Badge>}
            <span className="tabular-nums">{money(totals.total)}</span>
          </span>
        </li>
      </ul>
    </div>
  );
}

/** Rate card vs this quote, side by side. Only this quote is ever discounted. */
export function QuoteTotals({
  card,
  final,
  discountReason,
}: {
  card: QuoteTotalsDto | null;
  final: QuoteTotalsDto;
  /** Shown under the discount row; SavedQuoteView passes the 'discountPct' change's reason. */
  discountReason?: string;
}) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row">
      {card && <TotalsColumn title="Rate card" totals={card} />}
      <TotalsColumn
        title="This quote"
        totals={final}
        chip={card ? `${signedMoney(final.total - card.total)} vs rate card` : null}
        discountReason={discountReason}
      />
    </div>
  );
}

/** The waiting terms: never in the total, only stated. */
export function WaitingTerms({ text }: { text: string }) {
  return (
    <QuoteNote tone="info" icon={<Icon name="clock" size={14} />}>
      {text}
    </QuoteNote>
  );
}

export function Warnings({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <ul className="list-disc pl-5 text-xs text-muted-foreground">
      {items.map((w) => (
        <li key={w}>{w}</li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------ edit pieces */

/**
 * A number box that keeps what is being typed ("2.", "") locally and commits
 * only parseable values, so a controlled number never fights the keyboard.
 * Empty commits null.
 */
function NumberBox({
  value,
  onValue,
  step,
  label,
  disabled,
  max,
}: {
  value: number | null;
  onValue: (v: number | null) => void;
  step: number;
  label: string;
  disabled?: boolean;
  /** Values above it are kept as typed but never committed. */
  max?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const shown = value === null ? '' : String(value);
  return (
    <Input
      type="number"
      inputMode="decimal"
      min={0}
      max={max}
      step={step}
      align="right"
      aria-label={label}
      disabled={disabled}
      value={text ?? shown}
      onFocus={() => setText(shown)}
      onBlur={() => setText(null)}
      onChange={(e) => {
        const raw = e.target.value;
        setText(raw);
        if (raw.trim() === '') return onValue(null);
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0 && (max === undefined || n <= max)) onValue(n);
      }}
      style={{ width: 120 }}
    />
  );
}

function ReasonBox({
  quote,
  reasonKey,
  label,
  placeholder = 'Why is this different from the rate card?',
}: {
  quote: UseQuoteDraft;
  reasonKey: string;
  label: string;
  placeholder?: string;
}) {
  return (
    <Input
      value={quote.draft.reasons[reasonKey] ?? ''}
      onChange={(e) => quote.setReason(reasonKey, e.target.value)}
      placeholder={placeholder}
      maxLength={300}
      aria-label={`Reason for ${label}`}
    />
  );
}

function RecalculateButton({ quote }: { quote: UseQuoteDraft }) {
  return (
    <Button
      variant={quote.stale ? 'primary' : 'utility'}
      size="sm"
      disabled={quote.calculating || quote.missing.length > 0}
      onClick={() => void quote.recalculate()}
      leadingIcon={<Icon name="refresh" size={14} />}
    >
      Recalculate
    </Button>
  );
}

const stepOf = (f: ValueField): number => 10 ** -PRECISION[f];

/* ------------------------------------------------------------------ editor */

export interface QuoteEditorProps {
  quote: UseQuoteDraft;
  /** Where to send the operator for the times the After Hour Charge needs. */
  afterHoursTimesHint?: string;
}

export function QuoteEditor({ quote, afterHoursTimesHint }: QuoteEditorProps) {
  const { calc, draft } = quote;

  // 1. Nothing can be priced yet.
  if (quote.missing.length) {
    return <QuoteNote tone="muted">Before this can be priced: {quote.missing.join(', ')}</QuoteNote>;
  }

  // 1a. No calculation yet.
  if (!calc) {
    if (quote.calculating) return <p className="text-sm text-muted-foreground">Working out the price…</p>;
    if (quote.error) {
      return (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-destructive">{quote.error}</p>
          <RecalculateButton quote={quote} />
        </div>
      );
    }
    return <RecalculateButton quote={quote} />;
  }

  const matched = calc.match.status === 'MATCHED';
  const dist = calc.distance;
  const ah = calc.afterHours;
  const ahIncluded = ah.lockedOn ? true : (draft.afterHours ?? ah.included);
  const ahRow = calc.services.find((s) => s.isAfterHours && s.additionalServiceId) ?? null;
  const services = calc.services.filter((s) => !s.isAfterHours && s.additionalServiceId);

  const shownValue = (f: ValueField): number | null => draft.overrides[f] ?? calc.values[f].final ?? null;
  const shownPrice = (s: QuoteServiceDto): number =>
    s.additionalServiceId ? (draft.serviceOverrides[s.additionalServiceId] ?? s.price) : s.price;

  const valueColumns: ColumnDef<{ f: ValueField }>[] = [
    { key: 'value', header: 'Value', width: 170, render: ({ f }) => VALUE_LABELS[f] },
    {
      key: 'card',
      header: 'Rate card',
      width: 120,
      render: ({ f }) => {
        const card = calc.values[f].card;
        return <span className="tabular-nums">{card === null ? '—' : formatValue(f, card)}</span>;
      },
    },
    {
      key: 'quote',
      header: 'Quote',
      width: 190,
      render: ({ f }) => (
        <div className="flex items-center gap-1">
          <NumberBox
            value={shownValue(f)}
            onValue={(v) => quote.setValue(f, v)}
            step={stepOf(f)}
            label={`${VALUE_LABELS[f]} (quote)`}
          />
          {draft.overrides[f] !== undefined && calc.values[f].card !== null && (
            <Button variant="ghost" size="sm" onClick={() => quote.setValue(f, null)}>
              Reset
            </Button>
          )}
        </div>
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      render: ({ f }) => {
        const v = shownValue(f);
        if (!matched) {
          const automatic = f !== 'levyPct' || (v ?? 0) > 0;
          return automatic ? (
            <span className="text-xs text-muted-foreground">Automatic: {calc.autoReason}</span>
          ) : null;
        }
        return sameValue(f, v, calc.values[f].card) ? null : (
          <ReasonBox quote={quote} reasonKey={f} label={VALUE_LABELS[f]} />
        );
      },
    },
  ];

  const serviceColumns: ColumnDef<QuoteServiceDto>[] = [
    { key: 'service', header: 'Service', width: 170, render: (s) => s.name },
    { key: 'card', header: 'Rate card', width: 120, render: (s) => <CardPrice s={s} /> },
    {
      key: 'quote',
      header: 'Quote',
      width: 190,
      render: (s) => (
        <NumberBox
          value={shownPrice(s)}
          onValue={(v) => quote.setServicePrice(s.additionalServiceId!, v)}
          step={0.01}
          label={`${s.name} (quote)`}
        />
      ),
    },
    {
      key: 'reason',
      header: 'Reason',
      render: (s) =>
        sameMoney(shownPrice(s), s.cardPrice) ? null : (
          <ReasonBox quote={quote} reasonKey={serviceKey(s.additionalServiceId!)} label={s.name} />
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      {/* 2. Match */}
      <MatchLine match={calc.match} editable />

      {/* 3. Distance */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">Distance</span>
          <span className="tabular-nums">{dist.km === null ? '—' : formatKm(dist.km)}</span>
          {dist.source && <Badge tone="neutral">{dist.source === 'GOOGLE' ? 'Google' : 'Typed'}</Badge>}
        </div>
        {dist.problem && (
          <QuoteNote tone="warning">
            <div>{dist.message}</div>
            <label className="mt-2 flex items-center gap-2 text-xs font-medium">
              Driving distance (km)
              <NumberBox
                value={draft.typedKm}
                onValue={(v) => quote.setTypedKm(v !== null && v > 0 ? v : null)}
                step={0.1}
                label="Driving distance (km)"
              />
            </label>
          </QuoteNote>
        )}
      </div>

      {/* 4. Values */}
      <Card padding={0}>
        <DataTable columns={valueColumns} rows={VALUE_FIELDS.map((f) => ({ f }))} rowKey={(r) => r.f} />
      </Card>

      {/* 5. Additional services */}
      {services.length > 0 && (
        <Card title="Additional services" padding={0}>
          <DataTable columns={serviceColumns} rows={services} rowKey={(s) => s.additionalServiceId!} />
        </Card>
      )}

      {/* 6. After Hour Charge */}
      {ah.available && (
        <div className="flex flex-col gap-2 rounded-md border p-3">
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium">
              <Switch
                checked={ahIncluded}
                onChange={(e) =>
                  // Agreeing with the suggestion means following it.
                  quote.setAfterHours(e.target.checked === (ah.suggested ?? false) ? null : e.target.checked)
                }
                disabled={ah.lockedOn}
              />
              Add After Hour Charge
            </label>
            {ah.lockedOn && <span className="text-xs text-muted-foreground">Ticked on the order</span>}
          </div>
          {ah.note && <p className="text-xs text-muted-foreground">{ah.note}</p>}
          {ah.suggested !== null && (
            <p className="text-xs">Suggested: {ah.suggested ? 'add it' : 'leave it off'}</p>
          )}
          {!ah.lockedOn && ah.suggested !== null && ahIncluded !== ah.suggested && (
            <ReasonBox quote={quote} reasonKey={AFTER_HOURS_KEY} label="After Hour Charge" />
          )}
          {ah.needsTimes && (
            <QuoteNote tone="warning">{afterHoursTimesHint ?? 'Enter the pickup-after and deliver-by times.'}</QuoteNote>
          )}
          {ahIncluded && ahRow && (
            <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-3 text-sm">
              <div className="flex flex-col gap-1">
                <span>{ahRow.name}</span>
                {!sameMoney(shownPrice(ahRow), ahRow.cardPrice) && (
                  <ReasonBox quote={quote} reasonKey={serviceKey(ahRow.additionalServiceId!)} label={ahRow.name} />
                )}
              </div>
              <CardPrice s={ahRow} />
              <NumberBox
                value={shownPrice(ahRow)}
                onValue={(v) => quote.setServicePrice(ahRow.additionalServiceId!, v)}
                step={0.01}
                label={`${ahRow.name} (quote)`}
              />
            </div>
          )}
        </div>
      )}

      {/* 7. Discount — % off this quote's total after tax; the card side is never discounted. */}
      <div className="flex flex-col gap-2">
        <label className="flex flex-wrap items-center gap-2 text-sm font-medium">
          Discount %
          <NumberBox
            value={draft.discountPct ?? 0}
            onValue={(v) => quote.setDiscountPct(v)}
            step={0.01}
            max={100}
            label="Discount %"
          />
          <span className="text-xs font-normal text-muted-foreground">Off this quote's total, after tax</span>
        </label>
        {(draft.discountPct ?? 0) > 0 && (
          <ReasonBox
            quote={quote}
            reasonKey={DISCOUNT_KEY}
            label="Discount"
            placeholder="Why is this discount given?"
          />
        )}
      </div>

      {/* 7a. Totals */}
      <QuoteTotals card={calc.card} final={calc.final} />

      {/* 8. Waiting terms */}
      <WaitingTerms text={calc.waitingTerms.text} />

      {/* 9. Warnings, notice, error */}
      <Warnings items={calc.warnings} />
      {quote.notice && <p className="text-sm text-hint-info">{quote.notice}</p>}
      {quote.error && <p className="text-sm text-destructive">{quote.error}</p>}

      {/* 10. Footer */}
      <div className="flex flex-wrap items-center gap-3">
        <RecalculateButton quote={quote} />
        {quote.calculating && <span className="text-xs text-muted-foreground">Working out the price…</span>}
        {quote.stale && !quote.calculating && (
          <span className="text-xs text-hint-warning-strong">
            Prices are out of date — Recalculate before saving.
          </span>
        )}
      </div>
    </div>
  );
}
