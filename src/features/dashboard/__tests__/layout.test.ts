import { describe, expect, it } from 'vitest';
import type { DashboardWidget } from '@/lib/api';
import { CARD_BY_ID, COLS, DEFAULT_LAYOUT, firstFree, sameLayout, tidy } from '../layout';
import { CARDS } from '../registry';

const at = (id: string, x: number, y: number, w: number, h: number): DashboardWidget => ({ id, x, y, w, h });

const overlaps = (list: DashboardWidget[]) =>
  list.some((a, i) =>
    list.slice(i + 1).some((b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h),
  );

describe('the default layout', () => {
  it('holds every card once and needs no tidying', () => {
    expect(DEFAULT_LAYOUT.map((p) => p.id).sort()).toEqual(CARDS.map((c) => c.id).sort());
    expect(tidy(DEFAULT_LAYOUT)).toEqual(DEFAULT_LAYOUT);
  });

  it('never goes under a smallest size', () => {
    for (const p of DEFAULT_LAYOUT) {
      const card = CARD_BY_ID.get(p.id);
      expect(p.w).toBeGreaterThanOrEqual(card!.minW);
      expect(p.h).toBeGreaterThanOrEqual(card!.minH);
    }
  });
});

describe('tidy', () => {
  it('drops cards that do not exist and a card listed twice', () => {
    const list = [at('overview', 0, 0, 4, 3), at('feedback', 4, 0, 4, 3), at('overview', 4, 0, 4, 3)];
    expect(tidy(list)).toEqual([at('overview', 0, 0, 4, 3)]);
  });

  it('keeps a card inside the 12 columns and at its smallest size', () => {
    expect(tidy([at('overview', 11, 0, 1, 1)])).toEqual([at('overview', 9, 0, 3, 2)]);
    expect(tidy([at('progress', -3, -2, 40, 4)])).toEqual([at('progress', 0, 0, 12, 4)]);
  });

  it('moves overlapping cards apart and closes the gaps', () => {
    const list = tidy([at('overview', 0, 5, 4, 3), at('alerts', 2, 6, 4, 3), at('failed', 8, 40, 4, 3)]);
    expect(overlaps(list)).toBe(false);
    expect(list).toEqual([at('overview', 0, 0, 4, 3), at('failed', 8, 0, 4, 3), at('alerts', 2, 3, 4, 3)]);
  });

  it('survives a layout that is broken in every way', () => {
    const broken = [
      null,
      'overview',
      {},
      { id: 'alerts' },
      { id: 'overview', x: 'left', y: NaN, w: null, h: Infinity },
      { id: 'team', x: 1.4, y: 1e300, w: 4.2, h: 9999 },
    ] as unknown as DashboardWidget[];
    const list = tidy(broken);
    expect(list.map((p) => p.id).sort()).toEqual(['alerts', 'overview', 'team']);
    expect(overlaps(list)).toBe(false);
    for (const p of list) {
      expect([p.x, p.y, p.w, p.h].every(Number.isInteger)).toBe(true);
      expect(p.x + p.w).toBeLessThanOrEqual(COLS);
      expect(p.h).toBeLessThanOrEqual(20);
    }
  });

  it('changes nothing the second time', () => {
    const once = tidy([at('team', 3, 9, 5, 5), at('failed', 0, 2, 6, 2), at('progress', 4, 2, 8, 4)]);
    expect(tidy(once)).toEqual(once);
  });
});

describe('firstFree', () => {
  it('starts at the top left', () => {
    expect(firstFree([], 4, 3)).toEqual({ x: 0, y: 0 });
  });

  it('takes a hole that is large enough, and passes one that is not', () => {
    const list = [at('overview', 0, 0, 4, 3), at('alerts', 8, 0, 4, 3)];
    expect(firstFree(list, 4, 3)).toEqual({ x: 4, y: 0 });
    expect(firstFree(list, 5, 3)).toEqual({ x: 0, y: 3 });
  });

  it('goes below a full dashboard', () => {
    expect(firstFree(DEFAULT_LAYOUT, 4, 3)).toEqual({ x: 0, y: 19 });
  });
});

describe('sameLayout', () => {
  it('looks at the places, not at the order they are listed in', () => {
    expect(sameLayout(DEFAULT_LAYOUT, [...DEFAULT_LAYOUT].reverse())).toBe(true);
  });

  it('sees a card that moved, was resized, or is missing', () => {
    const one = [at('overview', 0, 0, 4, 3)];
    expect(sameLayout(one, [at('overview', 1, 0, 4, 3)])).toBe(false);
    expect(sameLayout(one, [at('overview', 0, 0, 5, 3)])).toBe(false);
    expect(sameLayout(one, [at('alerts', 0, 0, 4, 3)])).toBe(false);
    expect(sameLayout(one, [])).toBe(false);
  });
});
