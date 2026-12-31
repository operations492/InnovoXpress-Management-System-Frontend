import { useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Icon, IconButton, Input } from '@/ui';
import { Popover, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import {
  ServicePickerContent,
  ServicePickerEmpty,
  ServicePickerHeading,
  ServicePickerRow,
  ServicePickerStatus,
  ServicePickerTrigger,
  ServicePickerWarning,
  type ServicePickerTag,
} from '@/features/tasks/components/ServicePickerPanel';
import {
  api,
  type EditInvoiceLinePayload,
  type InvoiceLineDto,
  type InvoiceLineServiceOptionsDto,
  type InvoicePriceLineDto,
  type PriceLineKindDto,
  type RateTermsDto,
  type RateTermsInput,
} from '@/lib/api';
import { Chip, NUM, T_TH } from './invoiceUi';

/*
 * The Price tab of one job on an invoice: a single table that reads top to
 * bottom the way the server does the sum — carriage, the levy on it, the
 * services, subtotal, tax, total.
 *
 * A quoted job shows three prices per row (rate card, quote, charged) and where
 * the charge comes from. Every other job shows what is charged and nothing
 * else: two columns of dashes would only be noise.
 *
 * Every change is a draft until Save, and Save is one request. Levy and tax
 * AMOUNTS are never typed — they are percentages of the rows above them, so only
 * the rate can change and the server works the amount out. Distance and Waiting
 * amounts are worked out from their terms too, so you change the terms, not the
 * amount. While drafts are open the table previews that same arithmetic, so the
 * total moves as you type.
 *
 * Distance and Waiting carry their terms — the free allowance and the price per
 * unit — for each side shown. Typing a term sends that side's four terms
 * together and the server works both rows out again from them; a row charged
 * from that side follows, and its amount is shown worked out as you type.
 */

type Side = 'CARD' | 'QUOTE';
type CarriageKind = 'BASE' | 'DISTANCE' | 'WAITING';
type TermField = keyof RateTermsInput;

const CARRIAGE: PriceLineKindDto[] = ['BASE', 'DISTANCE', 'WAITING'];

/** Distance and Waiting: worked out from their terms, so their amount is never typed or sent. */
const fromTermsKind = (k: PriceLineKindDto): k is 'DISTANCE' | 'WAITING' =>
  k === 'DISTANCE' || k === 'WAITING';

/** Where each carriage row's amount goes in the edit request. */
const CARRIAGE_FIELD: Record<CarriageKind, 'baseAmount' | 'distanceAmount' | 'waitingAmount'> = {
  BASE: 'baseAmount',
  DISTANCE: 'distanceAmount',
  WAITING: 'waitingAmount',
};

/*
 * The rows of a quoted job an admin may charge from the other side. Keyed on
 * the kind, never on `p.editable`: the levy cannot be typed, yet its card and
 * quoted prices can still differ.
 */
const SWITCHABLE: PriceLineKindDto[] = ['BASE', 'DISTANCE', 'WAITING', 'SERVICE', 'LEVY'];
/** Rows whose amount can be typed over, so a null source on one means "set by hand". */
const TYPEABLE: PriceLineKindDto[] = ['BASE', 'DISTANCE', 'WAITING', 'SERVICE'];

/** The largest amount one row may be set to. */
const MAX_AMOUNT = 9_999_999;
/** The most hand-added lines one job may carry — the edit endpoint refuses a longer list. */
const MAX_MANUAL = 20;

const SIDES: Side[] = ['CARD', 'QUOTE'];
const SIDE_NAME: Record<Side, string> = { CARD: 'Rate card', QUOTE: 'Quoted' };
const SIDE_KEY: Record<Side, 'card' | 'quote'> = { CARD: 'card', QUOTE: 'quote' };

/** Every term a side is sent with — always all four, or the server refuses the side. */
const TERM_FIELDS: TermField[] = ['freeKm', 'ratePerKm', 'freeWaitMinutes', 'waitRatePerMinute'];
/** The terms shown beneath each carriage row that has any. */
const TERMS_OF: Partial<Record<PriceLineKindDto, TermField[]>> = {
  DISTANCE: ['freeKm', 'ratePerKm'],
  WAITING: ['freeWaitMinutes', 'waitRatePerMinute'],
};
/** Names and the server's bounds (invoice edit schema). */
const TERM: Record<TermField, { label: string; max: number; whole?: boolean; price?: boolean }> = {
  freeKm: { label: 'Free km', max: 10_000 },
  ratePerKm: { label: 'Price per km', max: 1_000, price: true },
  freeWaitMinutes: { label: 'Free waiting (min)', max: 1_440, whole: true },
  waitRatePerMinute: { label: 'Waiting price per min', max: 100, price: true },
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** The server's own rounding (invoices.service editLine): no epsilon, so the preview matches what Save stores. */
const serverRound2 = (n: number) => Math.round(n * 100) / 100;
const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0);
/** A table cell: plain two decimals, so the columns line up. */
const fmt = (n: number) => n.toFixed(2);
/** One amount on its own — in a sentence, or the total. */
const money = (n: number) => `$${n.toFixed(2)}`;
const pct = (n: number) => `${round2(n)}%`;

/** Two prices that differ to the cent. False when either is missing. */
function differs(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && Math.round(a * 100) !== Math.round(b * 100);
}

/** One side's prices added up, or null when any of them is missing. */
function sumOrNull(ns: Array<number | null>): number | null {
  let total = 0;
  for (const n of ns) {
    if (n === null) return null;
    total += n;
  }
  return serverRound2(total);
}

/** A typed amount in dollars, or null when it cannot be charged as typed. */
function parseAmount(v: string, min = 0): number | null {
  const s = v.replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const r = round2(n);
  return r >= min && r <= MAX_AMOUNT ? r : null;
}

/** A hand-added line's amount: it may be a credit or a discount, so it may go below zero. */
const parseManual = (v: string) => parseAmount(v, -MAX_AMOUNT);

/** A typed percentage, or null when it is not one from 0 to 100. */
function parsePct(v: string): number | null {
  const s = v.replace(/[%\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const r = round2(n);
  return r >= 0 && r <= 100 ? r : null;
}

/* ----------------------------------------------------------------- terms */

/** Up to four decimals, trailing zeros dropped: 4, 12.4, 0.125. */
const num = (n: number) => String(Math.round(n * 10_000) / 10_000);
/** True when a price has nothing finer than cents. */
const inCents = (n: number) => Math.abs(Math.round(n * 100) - n * 100) < 1e-6;
/** A unit price: to the cent, or as finely as it was set. */
const unitPrice = (n: number) => (inCents(n) ? money(n) : `$${num(n)}`);

/** A term as it reads on its own, unit included. */
function termText(f: TermField, n: number): string {
  switch (f) {
    case 'freeKm':
      return `${num(n)} km`;
    case 'ratePerKm':
      return `${unitPrice(n)}/km`;
    case 'freeWaitMinutes':
      return `${num(n)} min`;
    case 'waitRatePerMinute':
      return `${unitPrice(n)}/min`;
  }
}

/** A term as its input starts out: blank when the side has none. */
function termDraft(f: TermField, n: number | null): string {
  if (n === null) return '';
  return TERM[f].price && inCents(n) ? n.toFixed(2) : num(n);
}

/** A typed term, or null when it is blank or outside what the server accepts. */
function parseTerm(f: TermField, v: string): number | null {
  const s = v.replace(/[$,\s]/g, '');
  if (s === '') return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n * 10_000) / 10_000;
  if (r < 0 || r > TERM[f].max) return null;
  if (TERM[f].whole && !Number.isInteger(r)) return null;
  return r;
}

/** A term typed away from what was saved. One that cannot be read counts as moved. */
function termMoved(f: TermField, v: string, saved: number | null): boolean {
  if (v.trim() === '') return saved !== null;
  const n = parseTerm(f, v);
  return n === null || saved === null || Math.round(n * 10_000) !== Math.round(saved * 10_000);
}

/** The contract's Distance and Waiting, rounded as the server rounds. */
const distanceAmount = (km: number, freeKm: number, perKm: number) =>
  serverRound2(Math.max(0, km - freeKm) * perKm);
const waitingAmount = (minutes: number, freeMinutes: number, perMinute: number) =>
  serverRound2(Math.max(0, minutes - freeMinutes) * perMinute);

/**
 * Whether the job has the figure a Distance or Waiting row is worked out from.
 * Without one the server leaves the row alone when terms are saved — it keeps
 * its amount, and an amount typed for it applies — so it is never "from terms".
 */
function measuredFor(kind: 'DISTANCE' | 'WAITING', line: InvoiceLineDto): boolean {
  return kind === 'DISTANCE' ? line.distanceKm !== null : line.waitMinutes !== null;
}

/** One carriage row's amount worked out from one side's four terms. Only called for a measured row. */
function termsAmount(kind: 'DISTANCE' | 'WAITING', t: RateTermsInput, line: InvoiceLineDto): number {
  return kind === 'DISTANCE'
    ? distanceAmount(line.distanceKm ?? 0, t.freeKm, t.ratePerKm)
    : waitingAmount(line.waitMinutes ?? 0, t.freeWaitMinutes, t.waitRatePerMinute);
}

/** A side's saved terms. The fallback covers a payload from before terms were sent. */
function storedTerms(line: InvoiceLineDto, side: Side): RateTermsDto | null {
  return line.rateTerms?.[SIDE_KEY[side]] ?? null;
}

function hasAnyTerm(t: RateTermsDto | null): boolean {
  return t !== null && TERM_FIELDS.some((f) => t[f] !== null);
}

/** "a", "a and b", "a, b and c". */
function listOf(words: string[]): string {
  return words.length <= 1
    ? (words[0] ?? '')
    : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/**
 * The working of one carriage row from one side's terms, in words, and the
 * amount it comes to. Null when the job was not measured or the side lacks a
 * term the row needs — the caller says which.
 */
function mathsOf(
  kind: 'DISTANCE' | 'WAITING',
  t: RateTermsDto | null,
  line: InvoiceLineDto,
): { text: string; amount: number } | null {
  if (kind === 'DISTANCE') {
    const km = line.distanceKm;
    if (km === null || t === null || t.freeKm === null || t.ratePerKm === null) return null;
    const free = t.freeKm;
    const per = t.ratePerKm;
    const billable = Math.max(0, km - free);
    const amount = distanceAmount(km, free, per);
    if (free <= 0) return { text: `${num(km)} km × ${unitPrice(per)}/km = ${money(amount)}`, amount };
    if (billable === 0) {
      return { text: `First ${num(free)} km free · all ${num(km)} km within it = ${money(amount)}`, amount };
    }
    return {
      text: `First ${num(free)} km free · ${num(km)} km − ${num(free)} km = ${num(billable)} km × ${unitPrice(per)}/km = ${money(amount)}`,
      amount,
    };
  }

  const total = line.waitMinutes;
  if (total === null || t === null || t.freeWaitMinutes === null || t.waitRatePerMinute === null) {
    return null;
  }
  const free = t.freeWaitMinutes;
  const per = t.waitRatePerMinute;
  const billable = Math.max(0, total - free);
  const amount = waitingAmount(total, free, per);
  const pickup = line.pickupWaitMinutes;
  const delivery = line.deliveryWaitMinutes;
  const waited =
    pickup !== null && delivery !== null
      ? `Pickup ${num(pickup)} min + delivery ${num(delivery)} min = ${num(total)} min`
      : `${num(total)} min waiting`;
  const charged =
    free <= 0
      ? `${num(total)} min × ${unitPrice(per)}/min = ${money(amount)}`
      : billable === 0
        ? `first ${num(free)} min free · all within it = ${money(amount)}`
        : `first ${num(free)} min free · ${num(billable)} min × ${unitPrice(per)}/min = ${money(amount)}`;
  return { text: `${waited} · ${charged}`, amount };
}

/* ------------------------------------------------------------------ rows */

interface Rows {
  carriage: InvoicePriceLineDto[];
  levy: InvoicePriceLineDto | undefined;
  services: InvoicePriceLineDto[];
  manual: InvoicePriceLineDto[];
  tax: InvoicePriceLineDto | undefined;
}

/** The job's price lines split into the table's blocks, each in the server's order. */
function rowsOf(line: InvoiceLineDto): Rows {
  const sorted = [...line.priceLines].sort((a, b) => a.sortOrder - b.sortOrder);
  return {
    carriage: sorted.filter((p) => CARRIAGE.includes(p.kind)),
    levy: sorted.find((p) => p.kind === 'LEVY'),
    services: sorted.filter((p) => p.kind === 'SERVICE'),
    manual: sorted.filter((p) => p.kind === 'MANUAL'),
    tax: sorted.find((p) => p.kind === 'TAX'),
  };
}

/*
 * A job is shown as quoted when it is priced from its quote, or when it has
 * one and the server sent prices to compare. A job switched to the rate card
 * keeps its quote but carries no comparison, and three columns of dashes
 * would say nothing.
 */
function isQuoted(line: InvoiceLineDto): boolean {
  return (
    line.priceSource === 'QUOTE' ||
    (line.quote !== null &&
      line.priceLines.some((p) => p.cardAmount !== null || p.quotedAmount !== null))
  );
}

/**
 * The side whose terms a carriage row is charged from, as the server decides
 * it (invoices.service editLine): on a job priced from its quote it is the
 * row's own source, and null — typed by hand — follows neither; on any other
 * job it is the card's. Keyed on `priceSource`, not on how the job is shown.
 */
function chargedSideOf(p: InvoicePriceLineDto, line: InvoiceLineDto): Side | null {
  return line.priceSource === 'QUOTE' ? p.source : 'CARD';
}

/** The sides whose terms the table shows: the card's, and the quote's on a quoted job. */
function termSidesOf(quoted: boolean): Side[] {
  return quoted ? SIDES : ['CARD'];
}

/** The sides whose terms may be typed: a quote with no terms at all has nothing to change. */
function typedSidesOf(line: InvoiceLineDto, quoted: boolean): Side[] {
  return termSidesOf(quoted).filter((s) => s === 'CARD' || storedTerms(line, s) !== null);
}

/* ---------------------------------------------------------------- drafts */

/** A hand-added price line as typed. `origin` is the saved row it started from, if any. */
interface ManualDraft {
  uid: string;
  label: string;
  amount: string;
  origin: InvoicePriceLineDto | null;
  /** The service ticked in Add service that added this line, in this editing session. */
  serviceId?: string;
}

interface Drafts {
  /** Typed amounts of the rows that may be typed over (Base and services), by row key. */
  amounts: Record<string, string>;
  manual: ManualDraft[];
  levyPct: string;
  taxPct: string;
  /** Each side's four terms as typed; blank where the side has none. */
  terms: Record<Side, Record<TermField, string>>;
}

function termDraftsOf(t: RateTermsDto | null): Record<TermField, string> {
  return {
    freeKm: termDraft('freeKm', t?.freeKm ?? null),
    ratePerKm: termDraft('ratePerKm', t?.ratePerKm ?? null),
    freeWaitMinutes: termDraft('freeWaitMinutes', t?.freeWaitMinutes ?? null),
    waitRatePerMinute: termDraft('waitRatePerMinute', t?.waitRatePerMinute ?? null),
  };
}

function draftsOf(line: InvoiceLineDto): Drafts {
  const rows = rowsOf(line);
  return {
    terms: {
      CARD: termDraftsOf(storedTerms(line, 'CARD')),
      QUOTE: termDraftsOf(storedTerms(line, 'QUOTE')),
    },
    amounts: Object.fromEntries(
      [...rows.carriage, ...rows.services]
        .filter((p) => p.editable && !fromTermsKind(p.kind))
        .map((p) => [p.key, fmt(p.amount)]),
    ),
    manual: rows.manual.map((p) => ({
      uid: p.id,
      label: p.label,
      amount: fmt(p.amount),
      origin: p,
    })),
    levyPct: String(round2(line.levyPct)),
    taxPct: String(round2(line.taxPct)),
  };
}

/** A charge with no name would be dropped on save, taking its money with it. */
function labelMissing(m: ManualDraft): boolean {
  return m.label.trim() === '' && (parseManual(m.amount) ?? 0) !== 0;
}

/** What the typed terms change, side by side. */
interface TermsReview {
  /** Sides with a term typed away from what was saved; each is sent whole. */
  changed: Side[];
  /** A changed side's four terms, once all four can be sent. */
  values: Partial<Record<Side, RateTermsInput>>;
  /** Inputs to highlight, per side. */
  bad: Record<Side, Partial<Record<TermField, true>>>;
  /** Why a changed side cannot be sent yet, in words. */
  problems: string[];
  count: number;
}

/*
 * A side is sent as all four of its terms or not at all, so touching one term
 * puts all four on the line: the untouched ones go as they were saved, and a
 * side that never had one of them cannot be sent until it is filled in.
 */
function termsReviewOf(line: InvoiceLineDto, d: Drafts, quoted: boolean): TermsReview {
  const out: TermsReview = { changed: [], values: {}, bad: { CARD: {}, QUOTE: {} }, problems: [], count: 0 };
  for (const side of typedSidesOf(line, quoted)) {
    const saved = storedTerms(line, side);
    const draft = d.terms[side];
    const moved = TERM_FIELDS.filter((f) => termMoved(f, draft[f], saved?.[f] ?? null));
    if (moved.length === 0) continue;
    out.changed.push(side);
    out.count += moved.length;

    const values: Partial<RateTermsInput> = {};
    const missing: TermField[] = [];
    for (const f of TERM_FIELDS) {
      const n = parseTerm(f, draft[f]);
      if (n !== null) {
        values[f] = n;
        continue;
      }
      out.bad[side][f] = true;
      if (draft[f].trim() === '') missing.push(f);
      else {
        out.problems.push(
          `${SIDE_NAME[side]}: ${TERM[f].label} must be ${TERM[f].whole ? 'a whole number ' : ''}from 0 to ${TERM[f].max.toLocaleString('en-US')}.`,
        );
      }
    }
    if (missing.length > 0) {
      out.problems.push(
        `${SIDE_NAME[side]} terms are saved as a set of four: fill in ${listOf(missing.map((f) => TERM[f].label))}.`,
      );
    }
    if (TERM_FIELDS.every((f) => values[f] !== undefined)) out.values[side] = values as RateTermsInput;
  }
  return out;
}

/** What the drafts change, block by block, and whether they can be sent. */
interface Review {
  count: number;
  invalid: boolean;
  carriage: boolean;
  services: boolean;
  levy: boolean;
  tax: boolean;
  terms: TermsReview;
  /**
   * Measured Distance and Waiting rows charged from a side whose terms are being
   * typed, by key: the server works them out from those terms. The amount the
   * terms come to, or null while they cannot be sent.
   */
  fromTerms: Map<string, number | null>;
}

function reviewOf(line: InvoiceLineDto, rows: Rows, d: Drafts, quoted: boolean): Review {
  const terms = termsReviewOf(line, d, quoted);
  const fromTerms = new Map<string, number | null>();
  for (const p of rows.carriage) {
    if (!fromTermsKind(p.kind) || !measuredFor(p.kind, line)) continue;
    const side = chargedSideOf(p, line);
    if (side === null || !terms.changed.includes(side)) continue;
    const t = terms.values[side];
    fromTerms.set(p.key, t ? termsAmount(p.kind, t, line) : null);
  }

  // A value that cannot be read counts as a change: it no longer says what was saved.
  // Distance and Waiting have no typed amount, so they never count here.
  const moved = (p: InvoicePriceLineDto) => {
    const v = d.amounts[p.key];
    return v !== undefined && parseAmount(v) !== round2(p.amount);
  };
  const carriage = rows.carriage.filter(moved).length;
  const services = rows.services.filter(moved).length;
  const kept = new Set(d.manual.map((m) => m.origin?.id));
  // A new row counts once it would reach the payload or cannot be read; a blank one changes nothing.
  const manual =
    d.manual.filter((m) =>
      m.origin === null
        ? m.label.trim() !== '' || parseManual(m.amount) !== 0
        : m.label.trim() !== m.origin.label ||
          parseManual(m.amount) !== round2(m.origin.amount),
    ).length + rows.manual.filter((p) => !kept.has(p.id)).length;
  const levy = parsePct(d.levyPct) !== round2(line.levyPct);
  const tax = parsePct(d.taxPct) !== round2(line.taxPct);
  const invalid =
    Object.values(d.amounts).some((v) => parseAmount(v) === null) ||
    d.manual.some((m) => parseManual(m.amount) === null || labelMissing(m)) ||
    parsePct(d.levyPct) === null ||
    parsePct(d.taxPct) === null ||
    terms.problems.length > 0;

  return {
    count: carriage + services + manual + Number(levy) + Number(tax) + terms.count,
    invalid,
    carriage: carriage > 0,
    services: services + manual > 0,
    levy,
    tax,
    terms,
    fromTerms,
  };
}

/*
 * The one edit request for everything changed.
 *
 * The endpoint reads an absent field as "leave it alone", so only the blocks
 * that moved are sent. Within a block it is all or nothing: the carriage rows
 * together, and the services with the manual lines, because the manual list is
 * replaced whole — that is how a removed line is said.
 *
 * Distance and Waiting are never in the carriage block: their terms decide
 * them, so only `rateTerms` is sent for them.
 */
function payloadOf(line: InvoiceLineDto, rows: Rows, d: Drafts, r: Review): EditInvoiceLinePayload {
  const amountOf = (p: InvoicePriceLineDto) => parseAmount(d.amounts[p.key] ?? '') ?? p.amount;
  const body: EditInvoiceLinePayload = {};
  if (r.carriage) {
    for (const p of rows.carriage) {
      if (fromTermsKind(p.kind)) continue;
      body[CARRIAGE_FIELD[p.kind as CarriageKind]] = amountOf(p);
    }
  }
  const rateTerms: NonNullable<EditInvoiceLinePayload['rateTerms']> = {};
  for (const side of r.terms.changed) {
    const t = r.terms.values[side];
    if (t) rateTerms[SIDE_KEY[side]] = { ...t };
  }
  if (rateTerms.card || rateTerms.quote) body.rateTerms = rateTerms;
  if (r.services) {
    body.serviceAmounts = rows.services
      .filter((p) => p.editable)
      .map((p) => ({ key: p.key, amount: amountOf(p) }));
    body.manualLines = d.manual
      .filter((m) => m.label.trim() !== '')
      .map((m) => ({ label: m.label.trim(), amount: parseManual(m.amount) ?? 0 }));
  }
  if (r.levy) body.levyPct = parsePct(d.levyPct) ?? line.levyPct;
  if (r.tax) body.taxPct = parsePct(d.taxPct) ?? line.taxPct;
  return body;
}

/* ---------------------------------------------------------------- totals */

interface Totals {
  carriage: number;
  levy: number;
  subtotal: number;
  tax: number;
  total: number;
}

/**
 * What one row would be charged after Save: worked out from typed terms when
 * it is charged from them, otherwise as typed. Unreadable keeps the saved amount.
 */
function chargedOf(p: InvoicePriceLineDto, d: Drafts, r: Review | null): number {
  if (r?.fromTerms.has(p.key)) return r.fromTerms.get(p.key) ?? p.amount;
  const v = d.amounts[p.key];
  return v === undefined ? p.amount : (parseAmount(v) ?? p.amount);
}

/** What the server last worked out. */
function storedTotals(line: InvoiceLineDto, rows: Rows): Totals {
  return {
    carriage: round2(sum(rows.carriage.map((p) => p.amount))),
    levy: line.levyAmount,
    subtotal: round2(line.grandTotal - line.taxAmount),
    tax: line.taxAmount,
    total: line.grandTotal,
  };
}

/*
 * The server's formula run over the drafts: levy on the carriage, services and
 * manual lines added after it, tax on the subtotal, rounded at every step as
 * the server rounds. A value that cannot be read keeps its saved amount here;
 * the field itself is flagged. A row charged from typed terms is what those
 * terms come to.
 */
function liveTotals(line: InvoiceLineDto, rows: Rows, d: Drafts, r: Review): Totals {
  const charged = (p: InvoicePriceLineDto) => chargedOf(p, d, r);
  const carriage = serverRound2(sum(rows.carriage.map(charged)));
  const services = serverRound2(
    sum(rows.services.map(charged)) +
      sum(d.manual.filter((m) => m.label.trim() !== '').map((m) => parseManual(m.amount) ?? 0)),
  );
  const levy = serverRound2((carriage * (parsePct(d.levyPct) ?? line.levyPct)) / 100);
  const subtotal = serverRound2(carriage + services + levy);
  const tax = serverRound2((subtotal * (parsePct(d.taxPct) ?? line.taxPct)) / 100);
  return { carriage, levy, subtotal, tax, total: serverRound2(subtotal + tax) };
}

/* ------------------------------------------------------------- component */

export interface PriceTabProps {
  /** The invoice the job is on: the service picker asks for this job's priced services. */
  invoiceId: string;
  line: InvoiceLineDto;
  /** False once the invoice is approved: everything goes read-only. */
  editable: boolean;
  busy: boolean;
  /** Choosing the card or the quoted price for a row is an admin's call. */
  isAdmin: boolean;
  onSave: (body: EditInvoiceLinePayload) => void;
  /** Charge one row of a quoted job from the rate card or the quote. */
  onSwitchSource: (key: string, source: Side) => void;
}

const TD = 'px-2 py-2.5 align-middle text-[13px] text-foreground';
const SUM_TD = 'px-2 py-[5px] align-middle text-[13px] text-muted-foreground';
const TOTAL_TD = 'border-t border-border px-2 py-2.5 align-middle text-[14px] font-bold text-foreground';
const DIVIDER = 'border-b border-line-subtle';
const NUM_CELL = cn(NUM, 'whitespace-nowrap text-right text-foreground');
/** The compact inputs inside the table. */
const FIELD = 'h-[30px] rounded-lg bg-field px-2 text-[13px] text-foreground md:text-[13px]';
const INVALID = 'border-destructive ring-[3px] ring-destructive/20';
/** A term's row under Distance or Waiting: tucked under its row, quieter than it. */
const TERM_TD = 'px-2 py-[3px] align-middle text-[12.5px]';

export function PriceTab({
  invoiceId,
  line,
  editable,
  busy,
  isAdmin,
  onSave,
  onSwitchSource,
}: PriceTabProps) {
  const [drafts, setDrafts] = useState(() => draftsOf(line));
  const [draftsFor, setDraftsFor] = useState(line);
  const [notesOpen, setNotesOpen] = useState(false);
  const newRows = useRef(0);

  // A different job, or this one after a save or a switch: the server's numbers win.
  if (draftsFor !== line) {
    setDraftsFor(line);
    setDrafts(draftsOf(line));
  }

  const rows = rowsOf(line);
  const quoted = isQuoted(line);
  // The server only switches a row on a job priced from its quote.
  const canSwitch = editable && isAdmin && line.priceSource === 'QUOTE';
  const cols = quoted ? 5 : 2;

  const review = editable ? reviewOf(line, rows, drafts, quoted) : null;
  const dirty = review !== null && review.count > 0;
  const totals = review && dirty ? liveTotals(line, rows, drafts, review) : storedTotals(line, rows);

  // Terms: every side shown may be read; the typed ones only while the invoice is open.
  const termSides = termSidesOf(quoted);
  const typedSides = editable ? typedSidesOf(line, quoted) : [];
  const showTerms =
    typedSides.length > 0 || termSides.some((s) => hasAnyTerm(storedTerms(line, s)));
  const atCap = drafts.manual.length >= MAX_MANUAL;
  const levyPct = dirty ? (parsePct(drafts.levyPct) ?? line.levyPct) : line.levyPct;
  // A levy row with nothing on it is left out, unless one can be added here.
  const showLevy = rows.levy !== undefined || line.levyPct > 0 || editable;

  const cardCarriage = sumOrNull(rows.carriage.map((p) => p.cardAmount));
  const quotedCarriage = sumOrNull(rows.carriage.map((p) => p.quotedAmount));
  // Hand-added lines are on neither the card nor the quote (the server stores them with no card/quoted amount), and the card/quoted totals leave them out too.
  const cardSubtotal = sumOrNull([
    cardCarriage,
    rows.levy ? rows.levy.cardAmount : 0,
    ...rows.services.map((p) => p.cardAmount),
  ]);
  const quotedSubtotal = sumOrNull([
    quotedCarriage,
    rows.levy ? rows.levy.quotedAmount : 0,
    ...rows.services.map((p) => p.quotedAmount),
  ]);

  const setAmount = (key: string, v: string) =>
    setDrafts((d) => ({ ...d, amounts: { ...d.amounts, [key]: v } }));
  const setManual = (uid: string, patch: Partial<Pick<ManualDraft, 'label' | 'amount'>>) =>
    setDrafts((d) => ({
      ...d,
      manual: d.manual.map((m) => (m.uid === uid ? { ...m, ...patch } : m)),
    }));
  const removeManual = (uid: string) =>
    setDrafts((d) => ({ ...d, manual: d.manual.filter((m) => m.uid !== uid) }));
  /** A new hand-added line: blank, or a ticked service at its price — editable either way. */
  const addManual = (label = '', amount = '0.00', serviceId?: string) => {
    newRows.current += 1;
    const uid = `new-${newRows.current}`;
    setDrafts((d) =>
      d.manual.length >= MAX_MANUAL
        ? d
        : { ...d, manual: [...d.manual, { uid, label, amount, origin: null, serviceId }] },
    );
  };
  /** Takes back the lines ticking these services added; lines typed or saved are left alone. */
  const untickServices = (serviceIds: string[]) =>
    setDrafts((d) => ({
      ...d,
      manual: d.manual.filter((m) => m.serviceId === undefined || !serviceIds.includes(m.serviceId)),
    }));
  const setTerm = (side: Side, f: TermField, v: string) =>
    setDrafts((d) => ({ ...d, terms: { ...d.terms, [side]: { ...d.terms[side], [f]: v } } }));

  /** What a row would be charged after Save. */
  const chargedNow = (p: InvoicePriceLineDto) =>
    editable ? chargedOf(p, drafts, review) : p.amount;
  /** A side's terms as the working should read them: typed ones once they can be sent. */
  const termsIn = (side: Side): RateTermsDto | null =>
    review?.terms.values[side] ?? storedTerms(line, side);

  /*
   * Under Distance and Waiting: the working from the side the row is charged
   * from, so the reader can check the sum without a calculator. A row typed by
   * hand, or a side missing a term, keeps the server's own working. While the
   * other side's terms are being typed, what they will come to is said too.
   */
  const rowDetail = (p: InvoicePriceLineDto): ReactNode => {
    if (p.kind !== 'DISTANCE' && p.kind !== 'WAITING') return detailOf(p.detail, p);
    const kind = p.kind;
    const measured = kind === 'DISTANCE' ? line.distanceKm !== null : line.waitMinutes !== null;
    if (!measured) {
      return detailOf(kind === 'DISTANCE' ? 'Distance not measured' : 'Waiting not recorded', p);
    }
    const side = chargedSideOf(p, line);
    let text = p.detail;
    if (side !== null) {
      const m = mathsOf(kind, termsIn(side), line);
      if (m) {
        const now = chargedNow(p);
        text = differs(m.amount, now) ? `${m.text} · ${money(now)} charged instead` : m.text;
      }
    }
    const more = termSides
      .filter((s) => s !== side)
      .flatMap((s) => {
        const t = review?.terms.values[s];
        const m = t ? mathsOf(kind, t, line) : null;
        return m ? [`${SIDE_NAME[s]} after save: ${m.text}`] : [];
      });
    return detailOf(text, p, more);
  };

  /** One term's cell for one side: an input while it may be typed, its value otherwise. */
  const termCell = (side: Side, f: TermField): ReactNode => {
    if (typedSides.includes(side)) {
      return (
        <TermInput
          label={`${TERM[f].label} (${SIDE_NAME[side].toLowerCase()})`}
          value={drafts.terms[side][f]}
          integer={TERM[f].whole === true}
          invalid={review?.terms.bad[side][f] === true}
          onChange={(v) => setTerm(side, f, v)}
        />
      );
    }
    const v = storedTerms(line, side)?.[f] ?? null;
    return <span className="text-muted-foreground">{v === null ? '—' : termText(f, v)}</span>;
  };

  /** The term rows under Distance or Waiting, in the column of each side. */
  const termRows = (p: InvoicePriceLineDto): ReactNode => {
    const fields = TERMS_OF[p.kind];
    if (!fields || !showTerms) return null;
    return fields.map((f) => (
      <tr key={f} data-term={f}>
        <td className={cn(TERM_TD, 'whitespace-nowrap pl-5 text-muted-foreground')}>{TERM[f].label}</td>
        {quoted ? (
          <>
            <td className={cn(TERM_TD, NUM_CELL)}>{termCell('CARD', f)}</td>
            <td className={cn(TERM_TD, NUM_CELL)}>{termCell('QUOTE', f)}</td>
            <td className={TERM_TD} />
            <td className={TERM_TD} />
          </>
        ) : (
          <td className={cn(TERM_TD, NUM_CELL)}>{termCell('CARD', f)}</td>
        )}
      </tr>
    ));
  };

  const from = (p: InvoicePriceLineDto | undefined, kind: PriceLineKindDto) => (
    <PriceFrom
      p={p}
      kind={kind}
      canSwitch={canSwitch}
      busy={busy}
      dirty={dirty}
      onSwitch={onSwitchSource}
    />
  );

  const priceRow = (p: InvoicePriceLineDto) => {
    // Distance and Waiting: their terms decide the amount, so it is shown worked out, never typed.
    const fromTerms = fromTermsKind(p.kind);
    const worked = fromTermsKind(p.kind) && measuredFor(p.kind, line);
    const draft = editable && p.editable && !fromTerms ? drafts.amounts[p.key] : undefined;
    return (
      <LineRows
        key={p.id}
        quoted={quoted}
        item={<RowName label={p.label} service={p.kind === 'SERVICE'} />}
        card={p.cardAmount}
        quote={p.quotedAmount}
        charged={
          fromTerms ? (
            <InputAligned on={editable}>
              <span
                title={worked ? 'Worked out from the terms below' : undefined}
                data-testid={`terms-amount-${p.key}`}
              >
                <Amount value={chargedNow(p)} card={p.cardAmount} />
              </span>
            </InputAligned>
          ) : draft !== undefined ? (
            <AmountInput
              label={p.label}
              value={draft}
              card={p.cardAmount}
              onChange={(v) => setAmount(p.key, v)}
            />
          ) : (
            <Amount value={p.amount} card={p.cardAmount} />
          )
        }
        from={from(p, p.kind)}
        sub={termRows(p)}
        detail={rowDetail(p)}
      />
    );
  };

  const manualRow = (m: ManualDraft) => {
    const card = m.origin?.cardAmount ?? null;
    return (
      <LineRows
        key={m.uid}
        quoted={quoted}
        item={
          <span className="flex items-center gap-1.5">
            <Input
              value={m.label}
              placeholder="What is this for?"
              aria-invalid={labelMissing(m) || undefined}
              onChange={(e) => setManual(m.uid, { label: e.target.value })}
              className={cn(FIELD, 'min-w-[120px]', labelMissing(m) && INVALID)}
            />
            <IconButton
              size="sm"
              aria-label="Remove this line"
              className="shrink-0 text-muted-foreground hover:text-destructive"
              onClick={() => removeManual(m.uid)}
            >
              <Icon name="x" size={13} />
            </IconButton>
          </span>
        }
        card={card}
        quote={m.origin?.quotedAmount ?? null}
        charged={
          <AmountInput
            label="Amount"
            value={m.amount}
            card={card}
            min={-MAX_AMOUNT}
            onChange={(v) => setManual(m.uid, { amount: v })}
          />
        }
        from={from(m.origin ?? undefined, 'MANUAL')}
        detail={m.origin ? detailOf(m.origin.detail, m.origin) : null}
      />
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-[18px] pb-[18px] pt-4">
        {editable && (
          <p className="mb-1.5 text-[12px] text-muted-foreground">
            Type in Charged to change a price, then save.
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full border-separate border-spacing-0">
            <thead>
              <tr>
                <th className={T_TH}>Item</th>
                {quoted && <th className={cn(T_TH, 'text-right')}>Rate card</th>}
                {quoted && <th className={cn(T_TH, 'text-right')}>Quoted</th>}
                <th className={cn(T_TH, 'text-right')}>Charged</th>
                {quoted && <th className={T_TH}>Price from</th>}
              </tr>
            </thead>
            <tbody>
              {rows.carriage.map(priceRow)}
              {review && review.terms.problems.length > 0 && (
                <tr>
                  <td colSpan={cols} className={cn('px-2 py-2', DIVIDER)}>
                    <div role="alert" className="flex flex-col gap-0.5">
                      {review.terms.problems.map((m) => (
                        <p key={m} className="text-[12px] font-semibold text-destructive">
                          {m}
                        </p>
                      ))}
                    </div>
                  </td>
                </tr>
              )}

              <SumRow
                quoted={quoted}
                label={
                  <>
                    Carriage <span className="text-muted-foreground">(base + distance + waiting)</span>
                  </>
                }
                card={cardCarriage}
                quote={quotedCarriage}
                charged={<InputAligned on={editable}>{fmt(totals.carriage)}</InputAligned>}
              />

              {showLevy && (
                <LineRows
                  quoted={quoted}
                  item={
                    <span className="flex items-center gap-1.5 font-semibold text-foreground">
                      Levy
                      {editable ? (
                        <PctInput
                          label="Levy %"
                          value={drafts.levyPct}
                          onChange={(v) => setDrafts((d) => ({ ...d, levyPct: v }))}
                        />
                      ) : (
                        <Chip tone="same">{pct(line.levyPct)}</Chip>
                      )}
                    </span>
                  }
                  card={rows.levy?.cardAmount ?? null}
                  quote={rows.levy?.quotedAmount ?? null}
                  charged={
                    <InputAligned on={editable}>
                      <Amount value={totals.levy} card={rows.levy?.cardAmount ?? null} />
                    </InputAligned>
                  }
                  from={from(rows.levy, 'LEVY')}
                  detail={detailOf(
                    `${pct(levyPct)} of the carriage ${money(totals.carriage)} = ${money(totals.levy)} · added before services · tax is worked out after it`,
                    rows.levy,
                  )}
                />
              )}

              {rows.services.map(priceRow)}
              {/* Hand-added lines are drafts while the invoice is open, so they
                  can be renamed and removed; once it is closed they are rows
                  like any other. */}
              {editable ? drafts.manual.map(manualRow) : rows.manual.map(priceRow)}
              {editable && (
                <tr>
                  <td colSpan={cols} className="px-2 py-1.5">
                    <div className="flex flex-wrap items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-primary"
                        disabled={busy || atCap}
                        title={atCap ? `A job can carry at most ${MAX_MANUAL} added lines` : undefined}
                        leadingIcon={<Icon name="plus" size={13} />}
                        onClick={() => addManual()}
                      >
                        Add price line
                      </Button>
                      <ServicePicker
                        invoiceId={invoiceId}
                        lineId={line.id}
                        busy={busy}
                        atCap={atCap}
                        manual={drafts.manual}
                        onTick={(s) => addManual(s.name, fmt(s.rate), s.id)}
                        onUntick={untickServices}
                      />
                    </div>
                  </td>
                </tr>
              )}

              <SumRow
                quoted={quoted}
                label="Subtotal"
                card={cardSubtotal}
                quote={quotedSubtotal}
                charged={fmt(totals.subtotal)}
              />

              <SumRow
                quoted={quoted}
                label={
                  editable ? (
                    <span className="inline-flex items-center gap-1.5">
                      Tax
                      <PctInput
                        label="Tax %"
                        value={drafts.taxPct}
                        onChange={(v) => setDrafts((d) => ({ ...d, taxPct: v }))}
                      />
                    </span>
                  ) : (
                    `Tax ${pct(line.taxPct)}`
                  )
                }
                card={rows.tax?.cardAmount ?? null}
                quote={rows.tax?.quotedAmount ?? null}
                charged={fmt(totals.tax)}
                from={<SourceText source={rows.tax?.source ?? null} kind="TAX" />}
              />

              <tr>
                <td className={TOTAL_TD}>Total</td>
                {quoted && <td className={cn(TOTAL_TD, NUM_CELL)}>{maybe(line.cardGrandTotal)}</td>}
                {quoted && (
                  <td className={cn(TOTAL_TD, NUM_CELL)}>{maybe(line.quotedGrandTotal)}</td>
                )}
                <td className={cn(TOTAL_TD, NUM_CELL, 'text-[15px]')}>{money(totals.total)}</td>
                {quoted && <td className={TOTAL_TD} />}
              </tr>
            </tbody>
          </table>
        </div>

        {/* A quote's discount is never carried onto the invoice job by job: the
            invoice has one discount of its own, on its total after tax. */}
        {line.quote && (line.quote.discountPct ?? 0) > 0 && (
          <p className="mt-2 text-[12px] text-muted-foreground">
            {`Quoted with ${Number((line.quote.discountPct ?? 0).toFixed(2))}% discount (${line.quote.ref}) — not applied per job; use the invoice discount if needed.`}
          </p>
        )}

        {/* The server's own working, for when a number needs defending. Closed
            by default: most people came to read a price, not audit it. */}
        {line.ratingNotes && (
          <div className="mt-[18px] rounded-[11px] border border-border bg-muted">
            <button
              type="button"
              aria-expanded={notesOpen}
              onClick={() => setNotesOpen((o) => !o)}
              className="flex w-full items-center gap-[7px] px-3 py-[9px] text-left text-[13px] font-semibold text-foreground"
            >
              <Icon
                name="chevronRight"
                size={15}
                className={cn('shrink-0 transition-transform', notesOpen && 'rotate-90')}
              />
              Rating notes
            </button>
            {notesOpen && (
              <pre className="m-0 whitespace-pre-wrap pb-3 pl-[34px] pr-3 font-mono text-[12px] text-body">
                {line.ratingNotes}
              </pre>
            )}
          </div>
        )}
      </div>

      {review && dirty && (
        <div className="flex items-center gap-2.5 border-t border-border bg-unsaved px-[18px] py-2.5">
          <span role="status" className="flex-1 text-[12.5px] font-semibold text-tag-warning-text">
            {`${review.count} unsaved change${review.count === 1 ? '' : 's'}${
              review.invalid ? ' · fix the highlighted values' : ''
            }`}
          </span>
          <Button variant="utility" size="sm" onClick={() => setDrafts(draftsOf(line))}>
            Discard
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={busy || review.invalid}
            onClick={() => onSave(payloadOf(line, rows, drafts, review))}
          >
            Save changes
          </Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------- fragments */

/** A price that may not exist on one side (no card, not in the quote). */
function maybe(n: number | null): ReactNode {
  return n === null ? <span className="text-muted-foreground">—</span> : fmt(n);
}

/**
 * What sits under a row: the server's working for it, and — while the row is
 * charged from the quote — the quote's reason for differing from the card. Once
 * the row is charged from elsewhere the reason no longer explains anything.
 * `more` are further lines of working, set the same way under the first.
 */
function detailOf(
  text: string | null,
  p: InvoicePriceLineDto | undefined,
  more: string[] = [],
): ReactNode {
  const reason =
    p && p.source === 'QUOTE' && p.reason
      ? `Quote reason: “${p.reason}”${p.reasonBy ? ` — ${p.reasonBy}` : ''}`
      : null;
  if (!text && !reason && more.length === 0) return null;
  return (
    <>
      {text && <p className="text-[12px] text-muted-foreground">{text}</p>}
      {more.map((m) => (
        <p key={m} className="mt-0.5 text-[12px] text-muted-foreground">
          {m}
        </p>
      ))}
      {reason && (
        <p
          className={cn(
            'flex items-center gap-[5px] text-[12px] text-reason',
            (text || more.length > 0) && 'mt-1',
          )}
        >
          <Icon name="note" size={12} className="shrink-0" />
          {reason}
        </p>
      )}
    </>
  );
}

/**
 * One price: its main row, any rows of its own beneath it (Distance's and
 * Waiting's terms), and its working on a full-width row under those.
 */
function LineRows({
  quoted,
  item,
  card,
  quote,
  charged,
  from,
  sub,
  detail,
}: {
  quoted: boolean;
  item: ReactNode;
  card: number | null;
  quote: number | null;
  charged: ReactNode;
  from: ReactNode;
  sub?: ReactNode;
  detail: ReactNode;
}) {
  const hasDetail = detail !== null && detail !== undefined;
  const hasSub = sub !== null && sub !== undefined;
  const td = cn(TD, hasDetail || hasSub ? 'pb-[3px]' : DIVIDER);
  return (
    <>
      <tr>
        <td className={cn(td, 'whitespace-normal')}>{item}</td>
        {quoted && <td className={cn(td, NUM_CELL, 'text-muted-foreground')}>{maybe(card)}</td>}
        {quoted && <td className={cn(td, NUM_CELL)}>{maybe(quote)}</td>}
        <td className={cn(td, NUM_CELL)}>{charged}</td>
        {quoted && <td className={cn(td, 'whitespace-nowrap')}>{from}</td>}
      </tr>
      {sub}
      {/* Rows of its own and no working: the divider still has to close the price. */}
      {hasSub && !hasDetail && (
        <tr>
          <td colSpan={quoted ? 5 : 2} className={cn('h-1.5 p-0', DIVIDER)} />
        </tr>
      )}
      {hasDetail && (
        <tr>
          <td colSpan={quoted ? 5 : 2} className={cn('px-2 pb-2.5 pt-0 whitespace-normal', DIVIDER)}>
            {detail}
          </td>
        </tr>
      )}
    </>
  );
}

/** Carriage, Subtotal and Tax: worked out from the rows above, so set quieter. */
function SumRow({
  quoted,
  label,
  card,
  quote,
  charged,
  from,
}: {
  quoted: boolean;
  label: ReactNode;
  card: number | null;
  quote: number | null;
  charged: ReactNode;
  from?: ReactNode;
}) {
  return (
    <tr>
      <td className={SUM_TD}>{label}</td>
      {quoted && <td className={cn(SUM_TD, NUM_CELL)}>{maybe(card)}</td>}
      {quoted && <td className={cn(SUM_TD, NUM_CELL)}>{maybe(quote)}</td>}
      <td className={cn(SUM_TD, NUM_CELL)}>{charged}</td>
      {quoted && <td className={SUM_TD}>{from}</td>}
    </tr>
  );
}

function RowName({ label, service }: { label: string; service?: boolean }) {
  return (
    <span className="flex items-center gap-1.5 font-semibold text-foreground">
      {label}
      {service && <Chip tone="same">Service</Chip>}
    </span>
  );
}

/** A charged amount as text, in the primary colour when it is not the card's price. */
function Amount({ value, card }: { value: number; card: number | null }) {
  return (
    <span className={cn(differs(value, card) && 'font-semibold text-primary')}>{fmt(value)}</span>
  );
}

/** Text among the Charged inputs: ends where an input's digits end (8px padding + 1px border), as `.levy-val` does in the mockup. */
function InputAligned({ on, children }: { on: boolean; children: ReactNode }) {
  return on ? <span className="inline-block w-[92px] pr-[9px] text-right">{children}</span> : <>{children}</>;
}

function AmountInput({
  label,
  value,
  card,
  min = 0,
  onChange,
}: {
  label: string;
  value: string;
  card: number | null;
  /** The lowest amount accepted: zero, except on a hand-added line, which may be a credit. */
  min?: number;
  onChange: (v: string) => void;
}) {
  const parsed = parseAmount(value, min);
  return (
    <Input
      align="right"
      inputMode="decimal"
      aria-label={label}
      aria-invalid={parsed === null || undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        FIELD,
        NUM,
        'ml-auto w-[92px]',
        differs(parsed, card) && 'font-semibold text-primary',
        parsed === null && INVALID,
      )}
    />
  );
}

/** The levy's or the tax's rate: the one part of either that can be changed. */
function PctInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const invalid = parsePct(value) === null;
  return (
    <span className="inline-flex items-center gap-1 font-normal">
      <Input
        align="right"
        inputMode="decimal"
        aria-label={label}
        aria-invalid={invalid || undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={cn(FIELD, NUM, 'w-16', invalid && INVALID)}
      />
      <span className="text-muted-foreground">%</span>
    </span>
  );
}

/** One term of one side: free km, a price per km, free minutes or a price per minute. */
function TermInput({
  label,
  value,
  integer,
  invalid,
  onChange,
}: {
  label: string;
  value: string;
  integer: boolean;
  /** Set once the side is being typed and this term cannot be sent as it stands. */
  invalid: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <Input
      align="right"
      inputMode={integer ? 'numeric' : 'decimal'}
      aria-label={label}
      aria-invalid={invalid || undefined}
      placeholder="—"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(FIELD, NUM, 'ml-auto w-[92px]', invalid && INVALID)}
    />
  );
}

type ServiceOption = InvoiceLineServiceOptionsDto['services'][number];

/** Where a service's price comes from, tagged the way the consignment form's picker tags "their price". */
const SERVICE_SOURCE: Record<ServiceOption['source'], ServicePickerTag> = {
  CARD: { text: 'Card', tone: 'card' },
  GENERIC: { text: 'Generic', tone: 'card' },
  STANDARD: { text: 'Standard', tone: 'standard' },
};

const normalName = (s: string) => s.trim().toLowerCase();

/*
 * Add service: the services this job may be billed, each at the price it would
 * get, read from the server only once the list is opened. It looks and works
 * like the consignment form's Additional services (the same ServicePickerPanel
 * pieces): ticking a service adds a hand-added line at that price — the same
 * editable draft as Add price line, saved the same way — and unticking it takes
 * that unsaved line back, so nothing here prices anything by itself.
 *
 * A tick is remembered on the draft line it added (`serviceId`), not here, so a
 * line removed from the table, Discard, or a save all clear it with no
 * bookkeeping of their own. Services already on the job, and ones whose name a
 * typed or saved line already carries, show ticked and cannot be changed.
 *
 * The Radix popover, `modal`, for the reason ClientServicesField gives: the
 * panel may sit inside a Radix dialog, which makes everything outside it inert.
 */
function ServicePicker({
  invoiceId,
  lineId,
  busy,
  atCap,
  manual,
  onTick,
  onUntick,
}: {
  invoiceId: string;
  lineId: string;
  busy: boolean;
  /** At the hand-added line cap: nothing more may be ticked, though a tick may be taken back. */
  atCap: boolean;
  /** The hand-added lines as drafted. */
  manual: ManualDraft[];
  onTick: (s: ServiceOption) => void;
  onUntick: (serviceIds: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const options = useQuery({
    queryKey: ['invoice-line-service-options', invoiceId, lineId],
    queryFn: () => api.listInvoiceLineServiceOptions(invoiceId, lineId),
    enabled: open,
  });

  const ticked = new Set(manual.flatMap((m) => (m.serviceId === undefined ? [] : [m.serviceId])));
  // Lines not added by a tick here, so a service is not added twice by accident.
  const otherNames = new Set(
    manual.filter((m) => m.serviceId === undefined).map((m) => normalName(m.label)),
  );
  const count = ticked.size;
  const capText = `A job can carry at most ${MAX_MANUAL} added lines`;

  const card = options.data?.rateCard ?? null;
  const services = options.data?.services ?? [];
  const q = query.trim().toLowerCase();
  const match = (s: ServiceOption) => !q || s.name.toLowerCase().includes(q);
  const theirRows = services.filter((s) => s.source !== 'STANDARD').filter(match);
  const standardRows = services.filter((s) => s.source === 'STANDARD').filter(match);
  // With no card, the list is the standard one alone — as on an order with no customer.
  const showTheirs = card !== null || services.some((s) => s.source !== 'STANDARD');

  const option = (s: ServiceOption) => {
    const mine = ticked.has(s.id);
    const note = s.onJob
      ? 'on this job'
      : !mine && otherNames.has(normalName(s.name))
        ? 'added'
        : null;
    return (
      <ServicePickerRow
        key={s.id}
        name={s.name}
        rate={s.rate}
        checked={mine || note !== null}
        disabled={busy || note !== null || (atCap && !mine)}
        note={note}
        tag={SERVICE_SOURCE[s.source]}
        onToggle={(on) => (on ? onTick(s) : onUntick([s.id]))}
      />
    );
  };

  return (
    <Popover modal open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <ServicePickerTrigger
          open={open}
          muted={count === 0}
          // A line ticked here can always be taken back, even at the cap.
          disabled={busy || (atCap && count === 0)}
          title={atCap ? capText : undefined}
          className="w-[260px] max-w-full"
        >
          {count === 0 ? 'Add service…' : `Add service · ${count} added`}
        </ServicePickerTrigger>
      </PopoverTrigger>
      <ServicePickerContent
        query={query}
        onQueryChange={setQuery}
        count={count}
        onClear={() => onUntick([...ticked])}
        onDone={() => setOpen(false)}
        notice={atCap ? <ServicePickerWarning>{capText}.</ServicePickerWarning> : undefined}
      >
        {options.isPending ? (
          <ServicePickerStatus>Loading…</ServicePickerStatus>
        ) : options.isError ? (
          <ServicePickerStatus error>Couldn't load the services. Close and try again.</ServicePickerStatus>
        ) : (
          <>
            {/* ------------------------------------------- the job's rate card */}
            {showTheirs && (
              <>
                <ServicePickerHeading>
                  {card ? `Their rate card · ${card.name}` : 'Their rate card'}
                </ServicePickerHeading>
                {theirRows.length === 0 ? (
                  <ServicePickerEmpty>
                    {q ? 'Nothing matches.' : 'No charges are priced on their card.'}
                  </ServicePickerEmpty>
                ) : (
                  theirRows.map(option)
                )}
              </>
            )}

            {/* ------------------------------------------- the standard list */}
            <ServicePickerHeading>
              {showTheirs ? 'Standard list · billed at the standard price' : 'Standard list'}
            </ServicePickerHeading>
            {standardRows.length === 0 ? (
              <ServicePickerEmpty>
                {q
                  ? 'Nothing matches.'
                  : showTheirs
                    ? 'Every priced charge is already in their list above.'
                    : 'No services are priced for this job.'}
              </ServicePickerEmpty>
            ) : (
              standardRows.map(option)
            )}
          </>
        )}
      </ServicePickerContent>
    </Popover>
  );
}

const SOURCE_TEXT = {
  QUOTE: { text: 'Quote', tone: 'text-primary' },
  CARD: { text: 'Rate card', tone: 'text-body' },
  HAND: { text: 'Set by hand', tone: 'text-tag-warning-text' },
  AUTO: { text: 'Automatic', tone: 'text-muted-foreground' },
} as const;

/** Where a row is charged from, as words. Levy and tax with no side are worked out. */
function SourceText({ source, kind }: { source: Side | null; kind: PriceLineKindDto }) {
  const { text, tone } =
    SOURCE_TEXT[source ?? (kind === 'LEVY' || kind === 'TAX' ? 'AUTO' : 'HAND')];
  return <span className={cn('text-[12px] font-semibold', tone)}>{text}</span>;
}

/*
 * The Price from cell. An admin on an open, quoted job gets a Card / Quote
 * switch on the rows that have both sides; everyone else reads where the
 * charge comes from.
 */
function PriceFrom({
  p,
  kind,
  canSwitch,
  busy,
  dirty,
  onSwitch,
}: {
  p: InvoicePriceLineDto | undefined;
  kind: PriceLineKindDto;
  canSwitch: boolean;
  busy: boolean;
  dirty: boolean;
  onSwitch: (key: string, side: Side) => void;
}) {
  if (!p || !canSwitch || !SWITCHABLE.includes(p.kind)) {
    return <SourceText source={p?.source ?? null} kind={kind} />;
  }
  return (
    <div>
      <div className="inline-flex rounded-lg border border-border bg-muted p-0.5">
        <SideButton p={p} side="CARD" busy={busy} dirty={dirty} onSwitch={onSwitch} />
        <SideButton p={p} side="QUOTE" busy={busy} dirty={dirty} onSwitch={onSwitch} />
      </div>
      {/* Typed over by hand: neither side is charged, and either can be put back. */}
      {p.source === null && TYPEABLE.includes(p.kind) && (
        <div>
          <span className="mt-[5px] inline-block rounded-[5px] bg-tag-warning px-1.5 py-px text-[11px] font-bold text-tag-warning-text">
            Set by hand
          </span>
        </div>
      )}
    </div>
  );
}

/*
 * One half of the Card / Quote switch. A side with no price for the row is
 * refused with its reason, and so is every switch while typed changes are
 * unsaved: switching reprices the row on the server and would throw them away.
 */
function SideButton({
  p,
  side,
  busy,
  dirty,
  onSwitch,
}: {
  p: InvoicePriceLineDto;
  side: Side;
  busy: boolean;
  dirty: boolean;
  onSwitch: (key: string, side: Side) => void;
}) {
  const amount = side === 'CARD' ? p.cardAmount : p.quotedAmount;
  const missing =
    amount === null ? (side === 'CARD' ? 'No rate card price' : 'Not in the quote') : null;
  const pressed = p.source === side;
  return (
    <button
      type="button"
      aria-label={side === 'CARD' ? 'Use card price' : 'Use quoted price'}
      aria-pressed={pressed}
      title={missing ?? (dirty ? 'Save or discard your changes first' : undefined)}
      disabled={missing !== null || busy || dirty}
      onClick={() => {
        if (!pressed) onSwitch(p.key, side);
      }}
      className={cn(
        'rounded-md px-[9px] py-1 text-[11.5px] font-semibold text-muted-foreground disabled:cursor-not-allowed disabled:opacity-45',
        pressed
          ? 'bg-segment text-foreground shadow-[var(--shadow-segment)]'
          : 'enabled:hover:text-foreground',
        pressed && side === 'QUOTE' && 'text-primary',
      )}
    >
      {side === 'CARD' ? 'Card' : 'Quote'}
    </button>
  );
}
