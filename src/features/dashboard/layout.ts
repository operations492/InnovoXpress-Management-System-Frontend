/* Where the cards stand. Plain functions: no React, no saving. */
import type { DashboardWidget } from '@/lib/api';
import { CARDS } from './registry';

/** The grid both views draw, so nothing moves when Edit is pressed. Sizes in pixels. */
export const COLS = 12;
export const ROW = 84;
export const GAP = 16;
/** The server refuses a taller card. */
export const MAX_H = 20;

export const CARD_BY_ID = new Map(CARDS.map((c) => [c.id, c]));

/** What needs action is on top. */
export const DEFAULT_LAYOUT: DashboardWidget[] = [
  { id: 'overview', x: 0, y: 0, w: 4, h: 3 },
  { id: 'alerts', x: 4, y: 0, w: 4, h: 3 },
  { id: 'by-status', x: 8, y: 0, w: 4, h: 3 },
  { id: 'progress', x: 0, y: 3, w: 8, h: 4 },
  { id: 'last-deliveries', x: 8, y: 3, w: 4, h: 4 },
  { id: 'unassigned-due', x: 0, y: 7, w: 12, h: 4 },
  { id: 'driver-map', x: 0, y: 11, w: 8, h: 5 },
  { id: 'team', x: 8, y: 11, w: 4, h: 5 },
  { id: 'history', x: 0, y: 16, w: 4, h: 3 },
  { id: 'failed', x: 4, y: 16, w: 4, h: 3 },
  { id: 'by-customer', x: 8, y: 16, w: 4, h: 3 },
];

const byPlace = (a: DashboardWidget, b: DashboardWidget) => a.y - b.y || a.x - b.x;

const hits = (placed: readonly DashboardWidget[], x: number, y: number, w: number, h: number) =>
  placed.some((p) => x < p.x + p.w && p.x < x + w && y < p.y + p.h && p.y < y + h);

/** How many rows a layout takes. */
export const rowsOf = (widgets: readonly DashboardWidget[]) => widgets.reduce((n, p) => Math.max(n, p.y + p.h), 0);

/** A whole number between two limits; `fallback` when it is no number at all. */
const within = (n: unknown, min: number, max: number, fallback: number) =>
  Math.min(max, Math.max(min, typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : fallback));

/**
 * A layout that can be drawn, whatever was saved: only cards that exist, once
 * each, inside the grid and not under their smallest size, without overlaps or
 * gaps. Cards rise the way react-grid-layout lets them, so both views agree.
 * In reading order, which is also the order on a phone.
 */
export function tidy(widgets: readonly DashboardWidget[]): DashboardWidget[] {
  const seen = new Set<string>();
  const sized: DashboardWidget[] = [];
  for (const item of widgets) {
    const card = CARD_BY_ID.get(item?.id);
    if (!card || seen.has(card.id)) continue;
    seen.add(card.id);
    const w = within(item.w, card.minW, COLS, card.w);
    const h = within(item.h, card.minH, MAX_H, card.h);
    sized.push({ id: card.id, x: within(item.x, 0, COLS - w, 0), y: within(item.y, 0, Number.MAX_SAFE_INTEGER, 0), w, h });
  }

  const placed: DashboardWidget[] = [];
  for (const { id, x, y: wanted, w, h } of sized.sort(byPlace)) {
    let y = Math.min(wanted, rowsOf(placed));
    while (y > 0 && !hits(placed, x, y - 1, w, h)) y--;
    while (hits(placed, x, y, w, h)) y++;
    placed.push({ id, x, y, w, h });
  }
  return placed.sort(byPlace);
}

/** The first place, row by row from the top left, where a card of this size fits. */
export function firstFree(widgets: readonly DashboardWidget[], w: number, h: number): { x: number; y: number } {
  for (let y = 0; ; y++) {
    for (let x = 0; x + w <= COLS; x++) if (!hits(widgets, x, y, w, h)) return { x, y };
  }
}

/** The same cards in the same places, in whatever order they are listed. */
export function sameLayout(a: readonly DashboardWidget[], b: readonly DashboardWidget[]): boolean {
  if (a.length !== b.length) return false;
  const at = new Map(b.map((p) => [p.id, p]));
  return a.every((p) => {
    const q = at.get(p.id);
    return !!q && p.x === q.x && p.y === q.y && p.w === q.w && p.h === q.h;
  });
}
