import { describe, expect, it } from 'vitest';
import { BARCODE_MAX, fitsBarcode, mainNumber, nameSome, scanKey, secondNumber } from '@/domain/format';
import { makeTask } from '@/test/factory';

const OURS = 'DRZ-20261224-0001';

describe('mainNumber and secondNumber', () => {
  it('an order with an External ID goes by it, with our number behind it', () => {
    // As the API sends it, and as a table row holds it.
    const dto = { orderNo: OURS, clientReference: 'PO-1001' };
    const task = makeTask({ orderNo: OURS, externalId: 'PO-1001' });

    for (const order of [dto, task]) {
      expect(mainNumber(order)).toBe('PO-1001');
      expect(secondNumber(order)).toBe(OURS);
    }
  });

  it('our own number in that field is not an External ID: the server stores it there when none was typed', () => {
    for (const ref of [OURS, OURS.toLowerCase(), ` ${OURS} `, 'DRZ-20261224 -0001']) {
      expect(mainNumber({ orderNo: OURS, clientReference: ref })).toBe(OURS);
      expect(secondNumber({ orderNo: OURS, clientReference: ref })).toBeNull();
    }
  });

  it('empty, blank, null or missing means no External ID', () => {
    for (const order of [
      { orderNo: OURS },
      { orderNo: OURS, clientReference: null },
      { orderNo: OURS, clientReference: '   ' },
      { orderNo: OURS, externalId: '' },
    ]) {
      expect(mainNumber(order)).toBe(OURS);
      expect(secondNumber(order)).toBeNull();
    }
  });

  it('shows the External ID as it was typed, without the spaces around it', () => {
    expect(mainNumber({ orderNo: OURS, clientReference: ' po 1001 ' })).toBe('po 1001');
  });

  it('an order the server could not find has no number at all', () => {
    // `failed[]` of a bulk answer: callers fall back to the id.
    expect(mainNumber({ orderNo: null, clientReference: null })).toBe('');
    expect(secondNumber({ orderNo: null, clientReference: null })).toBeNull();
  });
});

describe('nameSome', () => {
  const order = (n: number, ref: string | null = null) => ({
    id: `c${n}`,
    orderNo: `DRZ-${n}`,
    clientReference: ref,
    message: 'Already delivered',
  });

  it('names up to five orders with the reason, by the number they go by', () => {
    const list = [order(1), order(2, 'PO-2'), { ...order(3), orderNo: null }];
    expect(nameSome(list)).toBe('DRZ-1 (Already delivered); PO-2 (Already delivered); c3 (Already delivered)');
    expect(nameSome([1, 2, 3, 4, 5].map((n) => order(n)))).not.toContain('more');
  });

  it('and only counts the ones after that', () => {
    const text = nameSome(Array.from({ length: 300 }, (_, i) => order(i + 1)));
    expect(text).toBe(
      'DRZ-1 (Already delivered); DRZ-2 (Already delivered); DRZ-3 (Already delivered); ' +
        'DRZ-4 (Already delivered); DRZ-5 (Already delivered); and 295 more',
    );
  });
});

describe('scanKey', () => {
  it('compares like a scanner: capitals and spaces do not count', () => {
    expect(scanKey(' po 10\t01 ')).toBe('PO1001');
    expect(scanKey(null)).toBe('');
    expect(scanKey(undefined)).toBe('');
  });
});

describe('fitsBarcode', () => {
  it('takes plain characters, up to the longest a label can hold', () => {
    expect(fitsBarcode('PO 1001/A')).toBe(true);
    expect(fitsBarcode('9'.repeat(BARCODE_MAX))).toBe(true);
    expect(fitsBarcode(` ${'9'.repeat(BARCODE_MAX)} `)).toBe(true);
    expect(fitsBarcode('9'.repeat(BARCODE_MAX + 1))).toBe(false);
  });

  it('refuses characters a barcode has no bars for', () => {
    expect(fitsBarcode('PO–1001')).toBe(false); // a long dash, as Word types it
    expect(fitsBarcode('É1')).toBe(false);
  });

  it('has nothing to say about an empty field', () => {
    expect(fitsBarcode('')).toBe(true);
  });
});
