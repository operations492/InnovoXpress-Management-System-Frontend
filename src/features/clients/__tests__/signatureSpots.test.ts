import { describe, expect, it } from 'vitest';
import {
  MIN_BOX,
  clampBox,
  defaultBox,
  moveBox,
  resizeBox,
  roundFields,
  summarizeFields,
  type SignatureField,
} from '../components/signatureSpots';

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h });

describe('clampBox', () => {
  it('leaves a box already inside the page alone', () => {
    expect(clampBox(box(0.1, 0.2, 0.3, 0.05))).toEqual(box(0.1, 0.2, 0.3, 0.05));
  });

  it('pulls a box back onto the page', () => {
    expect(clampBox(box(-0.2, 1.5, 0.3, 0.1))).toEqual(box(0, 0.9, 0.3, 0.1));
    const c = clampBox(box(0.9, 0.95, 0.3, 0.1));
    expect(c.x).toBeCloseTo(0.7);
    expect(c.y).toBeCloseTo(0.9);
  });

  it('enforces the minimum and maximum size', () => {
    expect(clampBox(box(0.5, 0.5, 0, -1))).toMatchObject({ w: MIN_BOX, h: MIN_BOX });
    expect(clampBox(box(0.5, 0.5, 2, 3))).toEqual(box(0, 0, 1, 1));
  });

  it('keeps the other properties', () => {
    const f: SignatureField = { leg: 'PICKUP', field: 'DATE', page: 2, x: 2, y: 0, w: 0.2, h: 0.03 };
    expect(clampBox(f)).toMatchObject({ leg: 'PICKUP', field: 'DATE', page: 2, x: 0.8 });
  });

  it('survives NaN', () => {
    expect(clampBox(box(NaN, NaN, NaN, NaN))).toEqual(box(0, 0, MIN_BOX, MIN_BOX));
  });
});

describe('moveBox', () => {
  it('moves by fractions without changing size', () => {
    const m = moveBox(box(0.1, 0.1, 0.2, 0.05), 0.2, 0.3);
    expect(m.x).toBeCloseTo(0.3);
    expect(m.y).toBeCloseTo(0.4);
    expect(m.w).toBe(0.2);
    expect(m.h).toBe(0.05);
  });

  it('stops at the page edges', () => {
    expect(moveBox(box(0.1, 0.1, 0.2, 0.05), -1, -1)).toEqual(box(0, 0, 0.2, 0.05));
    const m = moveBox(box(0.1, 0.1, 0.2, 0.05), 5, 5);
    expect(m.x).toBeCloseTo(0.8);
    expect(m.y).toBeCloseTo(0.95);
    expect(m.w).toBe(0.2);
  });
});

describe('resizeBox', () => {
  it('grows from the bottom-right corner', () => {
    const r = resizeBox(box(0.1, 0.1, 0.2, 0.05), 0.1, 0.05);
    expect(r).toMatchObject({ x: 0.1, y: 0.1 });
    expect(r.w).toBeCloseTo(0.3);
    expect(r.h).toBeCloseTo(0.1);
  });

  it('cannot grow past the page or shrink under the minimum', () => {
    const big = resizeBox(box(0.6, 0.7, 0.2, 0.05), 1, 1);
    expect(big.w).toBeCloseTo(0.4);
    expect(big.h).toBeCloseTo(0.3);
    expect(resizeBox(box(0.6, 0.7, 0.2, 0.05), -1, -1)).toMatchObject({ x: 0.6, y: 0.7, w: MIN_BOX, h: MIN_BOX });
  });
});

describe('defaultBox', () => {
  it('sizes signatures larger than name and date', () => {
    const sig = defaultBox('SIGNATURE', 'DELIVERY', 1);
    expect(sig).toMatchObject({ leg: 'DELIVERY', field: 'SIGNATURE', page: 1, w: 0.3, h: 0.06 });
    expect(defaultBox('NAME', 'PICKUP', 0)).toMatchObject({ w: 0.25, h: 0.03 });
    expect(defaultBox('DATE', 'PICKUP', 0)).toMatchObject({ w: 0.25, h: 0.03 });
    expect(defaultBox('TIME', 'PICKUP', 0)).toMatchObject({ w: 0.15, h: 0.03 });
  });

  it('lands near the top-left and stays on the page', () => {
    const b = defaultBox('SIGNATURE', 'PICKUP', 0);
    expect(b.x).toBeLessThan(0.2);
    expect(b.y).toBeLessThan(0.2);
    const low = defaultBox('DATE', 'DELIVERY', 0, 0.99);
    expect(low.y + low.h).toBeLessThanOrEqual(1);
  });

  it('never gives a negative page', () => {
    expect(defaultBox('NAME', 'PICKUP', -3).page).toBe(0);
  });
});

describe('roundFields', () => {
  it('rounds to 4 decimals', () => {
    const [f] = roundFields([{ leg: 'PICKUP', field: 'NAME', page: 0, x: 0.123456, y: 0.987654321, w: 0.0123456, h: 0.00999 }]);
    expect(f).toEqual({ leg: 'PICKUP', field: 'NAME', page: 0, x: 0.1235, y: 0.9877, w: 0.0123, h: 0.01 });
  });
});

describe('summarizeFields', () => {
  const f = (leg: SignatureField['leg'], field: SignatureField['field']) => ({ leg, field });

  it('groups by leg, in signature/name/date/time order, counting repeats', () => {
    expect(
      summarizeFields([
        f('DELIVERY', 'DATE'),
        f('PICKUP', 'NAME'),
        f('DELIVERY', 'SIGNATURE'),
        f('PICKUP', 'SIGNATURE'),
        f('DELIVERY', 'NAME'),
        f('PICKUP', 'DATE'),
        f('DELIVERY', 'SIGNATURE'),
        f('PICKUP', 'TIME'),
      ]),
    ).toBe('Pickup: signature, name, date, time · Delivery: signature ×2, name, date');
  });

  it('leaves out an empty leg and returns empty for nothing', () => {
    expect(summarizeFields([f('DELIVERY', 'SIGNATURE')])).toBe('Delivery: signature');
    expect(summarizeFields([])).toBe('');
  });
});
