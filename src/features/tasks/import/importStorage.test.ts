import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addPinBlock, readClientPrefs, readPinBlocks, saveImportPrefs, setPinBlock } from './importStorage';

const KEY = 'innovo.import.v1.client.c1';
const pickup = { line1: '1 St', city: 'Toronto', lat: 1, lng: 2 };

beforeEach(() => window.localStorage.clear());

describe('columns skipped before', () => {
  it('forgets a skip the import made because it did not know the column yet', () => {
    const mapping = { deliverby: null, waybill: null, gifts: null, reference: null, name: 'receiverName' };
    window.localStorage.setItem(KEY, JSON.stringify({ pickup, mapping }));
    expect(readClientPrefs('c1').mapping).toEqual({ gifts: null, reference: null, name: 'receiverName' });
  });

  it('covers all five new columns and the new External ID names', () => {
    const headers = ['readytime', 'pickupbefore', 'deliverafter', 'dueby', 'servicetype', 'consignmentno', 'awb', 'ponumber'];
    const mapping = Object.fromEntries(headers.map((h) => [h, null]));
    window.localStorage.setItem(KEY, JSON.stringify({ pickup, mapping }));
    expect(readClientPrefs('c1').mapping).toEqual({});
  });

  it('keeps a column matched by hand, whatever its name', () => {
    window.localStorage.setItem(KEY, JSON.stringify({ pickup, mapping: { service: 'notes' } }));
    expect(readClientPrefs('c1').mapping).toEqual({ service: 'notes' });
  });

  it('keeps a skip made since then', () => {
    saveImportPrefs({ id: 'c1', name: 'BHAS' }, pickup, { deliverby: null, waybill: null });
    expect(readClientPrefs('c1').mapping).toEqual({ deliverby: null, waybill: null });
  });
});

describe('orders waiting for a pin', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const put = (name: string, value: unknown) =>
    window.localStorage.setItem(`innovo.import.v1.pins.${name}`, JSON.stringify(value));
  const ids = () => readPinBlocks().map((b) => b.jobs.map((j) => j.id));

  it('come back oldest first, those tried before last, and what is left of a block replaces it', () => {
    put('b', { at: Date.now() - 1 * DAY, jobs: [{ id: 'o3', query: 'c' }] });
    put('a', { at: Date.now() - 2 * DAY, jobs: [{ id: 'o1', query: 'a' }, { id: 'o2', query: 'b' }] });
    addPinBlock([{ id: 'o4', query: 'd' }]);
    expect(ids()).toEqual([['o1', 'o2'], ['o3'], ['o4']]);

    const [first, second] = readPinBlocks();
    setPinBlock(first!, [first!.jobs[1]!]);
    setPinBlock(second!, []);
    // Behind the others now: a block that never succeeds must not stand in front of them for ever.
    expect(ids()).toEqual([['o4'], ['o2']]);
    expect(readPinBlocks()[1]!.at).toBe(first!.at);
  });

  it('what is left of a block counts, also when the browser has no room to write it down', () => {
    put('a', { at: Date.now(), jobs: [{ id: 'o1', query: 'a' }, { id: 'o2', query: 'b' }] });
    const [block] = readPinBlocks();
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    setPinBlock(block!, [block!.jobs[1]!]);
    expect(ids()).toEqual([['o2']]);
    full.mockRestore();
    setPinBlock(readPinBlocks()[0]!, []);
    expect(ids()).toEqual([]);
  });

  it('forgets a block older than a week and one it cannot read, and touches nothing else', () => {
    saveImportPrefs({ id: 'c1', name: 'BHAS' }, pickup, {});
    put('old', { at: Date.now() - 8 * DAY, jobs: [{ id: 'o1', query: 'a' }] });
    put('broken', 'x');
    put('odd', { at: Date.now(), jobs: [{ id: 'o2' }, { id: 'o3', query: 'c' }, null, { id: 'o4', query: 'd', pin: {} }] });
    expect(ids()).toEqual([['o3']]);
    expect(Object.keys(window.localStorage).sort()).toEqual([KEY, 'innovo.import.v1.lastClient', 'innovo.import.v1.pins.odd']);
  });
});
