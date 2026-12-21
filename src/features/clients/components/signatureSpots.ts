/**
 * Signature spots — where the receiver signs, prints their name, dates and times a
 * client's document. Framework-free so the geometry can be unit-tested.
 *
 * Every box is stored as fractions (0..1) of its page, measured from the
 * page's TOP-LEFT corner, so it survives any render size.
 */

export type SignatureLeg = 'PICKUP' | 'DELIVERY';
/**
 * DATE and TIME are separate boxes: customer paperwork (Purolator's) has
 * separate date and time spaces. Our own docket prints them together.
 */
export type SignatureFieldKind = 'SIGNATURE' | 'NAME' | 'DATE' | 'TIME';

export interface SignatureField {
  leg: SignatureLeg;
  field: SignatureFieldKind;
  /** 0-based page index. */
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Smallest box edge, as a fraction of the page. */
export const MIN_BOX = 0.01;

export const LEGS: readonly SignatureLeg[] = ['PICKUP', 'DELIVERY'];
export const FIELD_KINDS: readonly SignatureFieldKind[] = ['SIGNATURE', 'NAME', 'DATE', 'TIME'];

export const LEG_LABEL: Record<SignatureLeg, string> = { PICKUP: 'Pickup', DELIVERY: 'Delivery' };
/** DATE prints "Dec 12, 2026", TIME "2:05 PM" — both on the business clock. */
export const FIELD_LABEL: Record<SignatureFieldKind, string> = {
  SIGNATURE: 'Signature',
  NAME: 'Name',
  DATE: 'Date',
  TIME: 'Time',
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);

/** Keeps a box inside the page: size within [MIN_BOX, 1], position so the whole box fits. */
export function clampBox<T extends Box>(box: T): T {
  const w = clamp(finite(box.w, MIN_BOX), MIN_BOX, 1);
  const h = clamp(finite(box.h, MIN_BOX), MIN_BOX, 1);
  const x = clamp(finite(box.x, 0), 0, 1 - w);
  const y = clamp(finite(box.y, 0), 0, 1 - h);
  return { ...box, x, y, w, h };
}

/** Moves a box by a fraction of the page, keeping its size and staying on the page. */
export function moveBox<T extends Box>(box: T, dxFrac: number, dyFrac: number): T {
  const sized = clampBox(box);
  return clampBox({ ...sized, x: sized.x + dxFrac, y: sized.y + dyFrac });
}

/** Grows/shrinks a box from its bottom-right corner; the top-left stays put. */
export function resizeBox<T extends Box>(box: T, dwFrac: number, dhFrac: number): T {
  const b = clampBox(box);
  return {
    ...b,
    w: clamp(b.w + dwFrac, MIN_BOX, 1 - b.x),
    h: clamp(b.h + dhFrac, MIN_BOX, 1 - b.y),
  };
}

const DEFAULT_SIZE: Record<SignatureFieldKind, { w: number; h: number }> = {
  SIGNATURE: { w: 0.3, h: 0.06 },
  NAME: { w: 0.25, h: 0.03 },
  DATE: { w: 0.25, h: 0.03 },
  TIME: { w: 0.15, h: 0.03 },
};

/** Vertical stagger per kind so a fresh signature/name/date set doesn't pile up on one spot. */
const KIND_OFFSET: Record<SignatureFieldKind, number> = {
  SIGNATURE: 0,
  NAME: 0.07,
  DATE: 0.11,
  TIME: 0.15,
};

/**
 * A new box near the top-left of the page. `topFrac` lets the caller drop it
 * near the top of the part of the page that is currently scrolled into view.
 */
export function defaultBox(field: SignatureFieldKind, leg: SignatureLeg, page: number, topFrac = 0): SignatureField {
  const { w, h } = DEFAULT_SIZE[field];
  return clampBox({
    leg,
    field,
    page: Math.max(0, Math.floor(page)),
    x: leg === 'PICKUP' ? 0.06 : 0.1,
    y: clamp(topFrac, 0, 1) + 0.05 + KIND_OFFSET[field] + (leg === 'PICKUP' ? 0 : 0.02),
    w,
    h,
  });
}

const round4 = (v: number) => Math.round(v * 10000) / 10000;

/** Clamped and rounded to 4 decimals — the shape that gets saved. */
export function roundField(f: SignatureField): SignatureField {
  const c = clampBox(f);
  return { leg: c.leg, field: c.field, page: c.page, x: round4(c.x), y: round4(c.y), w: round4(c.w), h: round4(c.h) };
}

export function roundFields(fields: readonly SignatureField[]): SignatureField[] {
  return fields.map(roundField);
}

/**
 * "Pickup: signature, name, date, time · Delivery: signature ×2, name, date".
 * Legs with no spots are left out; no spots at all gives ''.
 */
export function summarizeFields(fields: readonly Pick<SignatureField, 'leg' | 'field'>[]): string {
  return LEGS.flatMap((leg) => {
    const parts = FIELD_KINDS.flatMap((kind) => {
      const n = fields.filter((f) => f.leg === leg && f.field === kind).length;
      if (n === 0) return [];
      const label = FIELD_LABEL[kind].toLowerCase();
      return [n > 1 ? `${label} ×${n}` : label];
    });
    return parts.length ? [`${LEG_LABEL[leg]}: ${parts.join(', ')}`] : [];
  }).join(' · ');
}
