import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pin } from './parseSheet';

/*
 * One call of `openPage` is one browser tab: its own modules, with the storage
 * and the locks of the browser shared between them. Behind them stand a pretend
 * TomTom (`tomtom` says how it answers) and a pretend server that, like the real
 * one, fills only orders without a pin.
 */

vi.mock('@/lib/geocode', async (original) => ({
  ...(await original<typeof import('@/lib/geocode')>()),
  geocodeAddress: vi.fn(),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  api: { savePins: vi.fn() },
}));

const MIN = 60_000;
const HOUR = 60 * MIN;

const pinOf = (q: string): Pin => ({ line1: q, city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43, lng: -79 });

let asked: string[];
let tomtom: (q: string) => 'ok' | 'none' | number;
/** Order id → the pin it holds. */
let server: Map<string, { lat: number; lng: number }>;
/** What each request carried. */
let saves: Array<Array<{ id: string; pin: { lat: number; lng: number }; province?: string; postcode?: string }>>;
/** A status the server refuses with, or 'down' for no answer. */
let refuse: ((ids: string[]) => number | 'down' | null) | null;

async function openPage() {
  vi.resetModules();
  const geocode = await import('@/lib/geocode');
  const { api, ApiError } = await import('@/lib/api');
  vi.mocked(geocode.geocodeAddress).mockImplementation(async (q) => {
    asked.push(q);
    await new Promise((r) => window.setTimeout(r, 300));
    const does = tomtom(q);
    if (typeof does === 'number') throw new geocode.GeocodeHttpError(does);
    return does === 'none' ? null : (pinOf(q) as never);
  });
  vi.mocked(api.savePins).mockImplementation(async (pins) => {
    saves.push(pins);
    await new Promise((r) => window.setTimeout(r, 100));
    const no = refuse?.(pins.map((p) => p.id));
    if (no === 'down') throw new TypeError('Failed to fetch');
    if (no) throw new ApiError(no, 'X', 'no');
    const updated = pins.filter((p) => !server.has(p.id));
    for (const p of updated) server.set(p.id, p.pin);
    return { updated: updated.map((p) => p.id), skipped: [] };
  });
  return import('./pinBacklog');
}

const orders = (name: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${name}${i}`, query: `${name}${i} St` }));
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const waiting = () => {
  const blocks = Object.entries({ ...window.localStorage }).filter(([k]) => k.startsWith('innovo.import.v1.pins.'));
  return blocks.flatMap(([, v]) => (JSON.parse(v as string) as { jobs: Array<{ id: string }> }).jobs.map((j) => j.id)).sort();
};

/** The browser's lock: one holder at a time, whichever tab it is in. */
function fakeLocks() {
  let last: Promise<unknown> = Promise.resolve();
  return {
    request: <T,>(_name: string, o: { signal: AbortSignal }, work: () => Promise<T>) => {
      const turn = last.then(() => {
        if (o.signal.aborted) throw o.signal.reason;
        return work();
      });
      last = turn.catch(() => undefined);
      return turn;
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  Object.defineProperty(navigator, 'locks', { value: fakeLocks(), configurable: true });
  asked = [];
  tomtom = () => 'ok';
  server = new Map();
  saves = [];
  refuse = null;
});

afterEach(() => {
  delete (navigator as { locks?: unknown }).locks;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('saving', () => {
  it('sends the pins found after Create in groups of 50, with province and postcode', async () => {
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('a', 120));
    await wait(60_000);
    expect(saves.map((s) => s.length)).toEqual([50, 50, 20]);
    expect(saves[0]![0]).toEqual({ id: 'a0', pin: { lat: 43, lng: -79 }, province: 'ON', postcode: 'M5H 1A1' });
    expect(server.size).toBe(120);
    expect(waiting()).toEqual([]);
  });

  it('forgets an address that does not exist, keeps one that got no answer, and never looks up a known pin', async () => {
    tomtom = (q) => (q === 'b1 St' ? 'none' : q === 'b2 St' ? 500 : 'ok');
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins([...orders('b', 4), { id: 'b9', query: 'b9 St', pin: { lat: 1, lng: 2 } }]);
    await wait(10_000);
    expect(saves.map((s) => s.map((p) => p.id).sort())).toEqual([['b0', 'b3', 'b9']]);
    expect(server.get('b9')).toEqual({ lat: 1, lng: 2 });
    expect(asked).not.toContain('b9 St');
    expect(waiting()).toEqual(['b2']);

    tomtom = () => 'ok';
    page.kickPinBacklog();
    await wait(2000);
    expect(server.has('b2')).toBe(true);
    expect(waiting()).toEqual([]);
  });

  it('a pin set by a person stays, and the order is not asked for again', async () => {
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('c', 3));
    server.set('c1', { lat: 50, lng: 50 });
    await wait(5000);
    expect(server.get('c1')).toEqual({ lat: 50, lng: 50 });
    expect(waiting()).toEqual([]);
  });

  it('a block the server refuses is kept and does not hold up the next one', async () => {
    refuse = (ids) => (ids.includes('d0') ? 400 : null);
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('d', 1));
    vi.setSystemTime(Date.now() + 5);
    page.queuePins(orders('e', 1));
    await wait(5000);
    expect([...server.keys()]).toEqual(['e0']);
    expect(waiting()).toEqual(['d0']);
  });
});

describe('when nobody answers', () => {
  it('an outage during a small import is not forgotten: the pins come ten minutes later', async () => {
    tomtom = () => 503;
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('m', 8));
    await wait(MIN);
    tomtom = () => 'ok';
    await wait(10 * MIN);
    expect(server.size).toBe(8);
    expect(waiting()).toEqual([]);
  });

  it('a few addresses without an answer, or a block refused because the sign-in lapsed, are tried again too', async () => {
    let bad = true;
    tomtom = (q) => (bad && ['n7 St', 'n90 St'].includes(q) ? 503 : 'ok');
    refuse = (ids) => (bad && ids.includes('n60') ? 401 : null);
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('n', 150));
    await wait(5 * MIN);
    // n7 found no answer; the block of n50 to n99 was refused.
    expect(server.size).toBe(99);
    bad = false;
    await wait(6 * MIN);
    expect(server.size).toBe(150);
    expect(waiting()).toEqual([]);
  });

  it('asks less and less often for an address that never answers, and at once when somebody presses Retry', async () => {
    tomtom = () => 400;
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('o', 1));
    const at: number[] = [];
    let before = 0;
    for (let m = 0; m < 12 * 60; m++) {
      await wait(MIN);
      if (asked.length > before) at.push(m);
      before = asked.length;
    }
    expect(at).toEqual([0, 10, 30, 70, 150, 310, 470, 630]);
    expect(asked).toHaveLength(16);

    tomtom = () => 'ok';
    page.kickPinBacklog();
    await wait(2000);
    expect(server.size).toBe(1);
  });

  it('waits ten minutes again once something came of it', async () => {
    tomtom = () => 503;
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('x', 2));
    // Tried after 0, 10, 30 and 70 minutes; at 70 one of the two is found.
    await wait(65 * MIN);
    tomtom = (q) => (q === 'x0 St' ? 'ok' : 503);
    await wait(6 * MIN);
    expect(server.size).toBe(1);
    tomtom = () => 'ok';
    await wait(10 * MIN);
    expect(server.size).toBe(2);
  });

  it('addresses TomTom always refuses do not hold up the orders behind them', async () => {
    tomtom = (q) => (q.startsWith('p') ? 400 : 'ok');
    const page = await openPage();
    page.startPinBacklog();
    // Enough of them to look like an outage.
    page.queuePins(orders('p', 20));
    await wait(MIN);
    page.queuePins(orders('q', 120));
    await wait(MIN);
    expect(server.size).toBe(120);
    await wait(24 * HOUR);
    expect(waiting()).toHaveLength(20);
  });

  it('a save whose answer is lost is sent again within seconds', async () => {
    let n = 0;
    refuse = () => ([2, 3, 6].includes(++n) ? 'down' : null);
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('r', 300));
    // 300 lookups take 66 s, the pauses 2 + 10 + 2 s.
    await wait(85_000);
    expect(server.size).toBe(300);
    expect(asked).toHaveLength(300);
    expect(waiting()).toEqual([]);
  });

  it('with the browser storage full or blocked, the pins are saved for as long as the page is open', async () => {
    const page = await openPage();
    page.startPinBacklog();
    let blocked = () => { throw new DOMException('full', 'QuotaExceededError'); };
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => blocked());
    tomtom = (q) => (q === 's3 St' ? 503 : 'ok');
    page.queuePins(orders('s', 60));
    await wait(MIN);
    expect(server.size).toBe(59);

    blocked = () => { throw new DOMException('no', 'SecurityError'); };
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => blocked());
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => blocked());
    page.queuePins(orders('t', 5));
    tomtom = () => 'ok';
    await wait(20 * MIN);
    expect(server.size).toBe(65);
    const sent = saves.flat().length;
    expect(sent).toBe(65);
    await wait(HOUR);
    expect(saves.flat()).toHaveLength(sent);
  });

  it('looks again by itself after ten minutes, and pays for no address twice', async () => {
    refuse = () => 'down';
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('f', 60));
    await wait(60_000);
    expect(server.size).toBe(0);
    expect(waiting()).toHaveLength(60);

    refuse = null;
    await wait(10 * 60_000);
    expect(server.size).toBe(60);
    expect(asked).toHaveLength(60);
    expect(waiting()).toEqual([]);
  });

  it('TomTom refusing everything costs a few calls, however many orders wait', async () => {
    tomtom = () => 429;
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('g', 500));
    await wait(5 * 60_000);
    expect(asked.length).toBeLessThanOrEqual(20);
    expect(saves).toEqual([]);
    expect(waiting()).toHaveLength(500);

    tomtom = () => 'ok';
    await wait(8 * 60_000);
    expect(server.size).toBe(500);
  });
});

describe('across pages', () => {
  it('goes on where it stopped when the console opens again', async () => {
    const first = await openPage();
    const close = first.startPinBacklog();
    first.queuePins(orders('h', 120));
    await wait(15_000);
    expect(server.size).toBe(50);
    close();
    await wait(60_000);
    expect(server.size).toBe(50);
    expect(waiting()).toHaveLength(70);

    (await openPage()).startPinBacklog();
    await wait(30_000);
    expect(server.size).toBe(120);
    expect(waiting()).toEqual([]);
  });

  it('starts nothing before somebody signs in, and stops at sign-out', async () => {
    const page = await openPage();
    page.queuePins(orders('i', 2));
    await wait(5000);
    expect(asked).toEqual([]);
    // React's StrictMode does exactly this: start, stop, start.
    page.startPinBacklog()();
    const stop = page.startPinBacklog();
    await wait(5000);
    expect(server.size).toBe(2);
    expect(saves).toHaveLength(1);
    stop();
    page.queuePins(orders('j', 2));
    await wait(5000);
    expect(server.size).toBe(2);
  });

  it('another tab gets its turn after the block in hand, not after the whole list', async () => {
    const page = await openPage();
    page.startPinBacklog();
    page.queuePins(orders('u', 500));
    await wait(5000);
    let savedBefore = -1;
    void navigator.locks.request('innovo.import.pins', { signal: new AbortController().signal }, async () => {
      savedBefore = server.size;
    });
    await wait(15_000);
    expect(savedBefore).toBe(50);
  });

  it('says which orders still wait, also when another tab saves them', async () => {
    refuse = () => 'down';
    const one = await openPage();
    one.startPinBacklog();
    let told = 0;
    const stop = one.watchPinBacklog(() => (told += 1));
    expect(one.ordersWaiting().size).toBe(0);
    one.queuePins(orders('v', 3));
    expect([...one.ordersWaiting()]).toEqual(['v0', 'v1', 'v2']);
    expect(one.ordersWaiting()).toBe(one.ordersWaiting());
    await wait(MIN);
    expect(one.ordersWaiting().size).toBe(3);

    refuse = null;
    one.kickPinBacklog();
    await wait(5000);
    expect(one.ordersWaiting().size).toBe(0);

    // The browser tells a tab about writes made in the others.
    window.localStorage.setItem('innovo.import.v1.pins.x', JSON.stringify({ at: Date.now(), jobs: orders('w', 1) }));
    const before = told;
    window.dispatchEvent(new StorageEvent('storage', { key: 'innovo.import.v1.pins.x' }));
    expect(told).toBe(before + 1);
    expect([...one.ordersWaiting()]).toEqual(['w0']);
    stop();
  });

  it('two tabs do not ask or send twice', async () => {
    const one = await openPage();
    one.startPinBacklog();
    const two = await openPage();
    two.startPinBacklog();
    one.queuePins(orders('k', 100));
    two.queuePins(orders('l', 30));
    one.kickPinBacklog();
    two.kickPinBacklog();
    await wait(60_000);
    const sent = saves.flat().map((p) => p.id);
    expect(sent).toHaveLength(130);
    expect(new Set(sent).size).toBe(130);
    expect(asked).toHaveLength(130);
    expect(waiting()).toEqual([]);
  });
});
