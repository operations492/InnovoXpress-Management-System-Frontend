import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PinAnswer } from './pinLookup';

/*
 * A pretend TomTom that answers after `latency`. The module keeps its pace and
 * its answers for as long as the page lives, so every test loads a fresh one.
 */

vi.mock('@/lib/geocode', async (original) => ({
  ...(await original<typeof import('@/lib/geocode')>()),
  geocodeAddress: vi.fn(),
}));

let lookup: typeof import('./pinLookup');
let geocode: typeof import('@/lib/geocode');
let asked: Array<{ q: string; at: number }>;
let most: number;
let latency: number;
/** What TomTom does with a query: a status to refuse with, 'none' for no match, 'hang' for no answer at all. */
let mode: (q: string) => number | 'ok' | 'none' | 'hang';

const pinOf = (q: string) => ({ line1: q, city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43, lng: -79 });

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const c = new AbortController();
    window.setTimeout(() => c.abort(new DOMException('no answer', 'TimeoutError')), ms);
    return c.signal;
  });
  vi.resetModules();
  geocode = await import('@/lib/geocode');
  lookup = await import('./pinLookup');
  asked = [];
  most = 0;
  latency = 300;
  mode = () => 'ok';
  let open = 0;
  vi.mocked(geocode.geocodeAddress).mockImplementation(async (q, signal) => {
    asked.push({ q, at: performance.now() });
    most = Math.max(most, ++open);
    const does = mode(q);
    try {
      await new Promise<void>((resolve, reject) => {
        if (does !== 'hang') window.setTimeout(resolve, latency);
        signal?.addEventListener('abort', () => reject(signal.reason as Error));
      });
    } finally {
      open -= 1;
    }
    if (typeof does === 'number') throw new geocode.GeocodeHttpError(does);
    return does === 'none' ? null : ({ ...pinOf(q), id: q, label: q } as never);
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const jobs = (name: string, n: number) => Array.from({ length: n }, (_, key) => ({ key, query: `${name}${key}` }));
const gaps = () => asked.slice(1).map((c, i) => Math.round(c.at - asked[i]!.at));

/** Runs the jobs to the end; `ms` is how long that took on the page's clock. */
async function run(list: Array<{ key: number; query: string }>, signal = new AbortController().signal) {
  const got = new Map<number, PinAnswer>();
  const from = performance.now();
  let ms = 0;
  const done = lookup
    .runPinLookups(list, signal, (key, answer) => got.set(key, answer))
    .then((complete) => {
      ms = performance.now() - from;
      return complete;
    });
  await vi.advanceTimersByTimeAsync(10 * 60_000);
  return { got, complete: await done, ms };
}

describe('pace', () => {
  it('starts one request every 220 ms and lets them overlap: 500 addresses in about 110 s', async () => {
    latency = 700;
    const { got, complete, ms } = await run(jobs('a', 500));
    expect(complete).toBe(true);
    expect(got.size).toBe(500);
    expect(new Set(gaps())).toEqual(new Set([220]));
    expect(most).toBe(4);
    expect(ms).toBeLessThan(112_000);
  });

  it('is shared by two runs, which never ask for the same address twice', async () => {
    const [one, two] = await Promise.all([
      run([...jobs('b', 8), { key: 99, query: ' b0 ' }]),
      run(jobs('b', 8)),
    ]);
    expect(asked.map((c) => c.q).sort()).toEqual(jobs('b', 8).map((j) => j.query));
    expect(Math.min(...gaps())).toBeGreaterThanOrEqual(220);
    expect([one!.got.size, two!.got.size]).toEqual([9, 8]);
  });

  it('does not stop when the clock of the computer is set back', async () => {
    const running = run(jobs('c', 4));
    vi.setSystemTime(Date.now() - 3_600_000);
    expect((await running).ms).toBeLessThan(2000);
  });

  it('never has more than 10 requests open when TomTom is slow', async () => {
    latency = 5000;
    const { got } = await run(jobs('d', 40));
    expect(most).toBe(10);
    expect(got.size).toBe(40);
  });
});

describe('answers', () => {
  it('are remembered, "no match" included; a lookup that failed is not', async () => {
    mode = (q) => (q === 'e1' ? 'none' : q === 'e2' ? 500 : 'ok');
    const { got } = await run(jobs('e', 4));
    expect([got.get(0), got.get(1), got.get(2)]).toEqual([pinOf('e0'), null, 'failed']);
    expect(lookup.cachedPin(' e1 ')).toBeNull();
    expect(lookup.cachedPin('e2')).toBeUndefined();

    asked.length = 0;
    mode = () => 'ok';
    const again = await run(jobs('e', 4));
    expect(asked.map((c) => c.q)).toEqual(['e2']);
    expect(again.got.get(2)).toEqual(pinOf('e2'));
  });

  it('one that never comes is tried twice, then failed, and holds up nobody else', async () => {
    mode = (q) => (q === 'f0' ? 'hang' : 'ok');
    const { got } = await run(jobs('f', 6));
    expect(asked.filter((c) => c.q === 'f0')).toHaveLength(2);
    expect(got.get(0)).toBe('failed');
    expect([1, 2, 3, 4, 5].map((k) => got.get(k))).toEqual([1, 2, 3, 4, 5].map((k) => pinOf(`f${k}`)));
  });

  it('an empty address costs no request', async () => {
    expect((await run([{ key: 0, query: '  ' }])).got.get(0)).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe('parcels for one address', () => {
  it('are one lookup, and one failure: twelve at a dock that hangs hold up nobody else', async () => {
    mode = (q) => (q === 'dock' ? 'hang' : 'ok');
    const dock = Array.from({ length: 12 }, (_, i) => ({ key: 100 + i, query: 'dock' }));
    const others = jobs('k', 60);
    const { got, complete } = await run([...others.slice(0, 5), ...dock, ...others.slice(5)]);
    expect(complete).toBe(true);
    expect(dock.map((j) => got.get(j.key))).toEqual(dock.map(() => 'failed'));
    expect(others.map((j) => got.get(j.key))).toEqual(others.map((j) => pinOf(j.query)));
    expect(asked.filter((c) => c.q === 'dock')).toHaveLength(2);
    // They did not take the places of ten open requests either.
    expect(new Set(gaps())).toEqual(new Set([220]));
  });
});

describe('a hidden tab', () => {
  it('keeps the pace, although the browser runs its timers once a minute', async () => {
    const at = window.setTimeout.bind(window);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void, ms = 0) => at(f, Math.ceil(ms / 60_000) * 60_000)) as never);
    // The timer inside a worker is not slowed down.
    class ClockWorker extends EventTarget {
      postMessage([id, ms]: [number, number]) {
        at(() => this.dispatchEvent(new MessageEvent('message', { data: id })), ms);
      }
    }
    vi.stubGlobal('Worker', ClockWorker);
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:clock' }));
    vi.mocked(geocode.geocodeAddress).mockImplementation(async (q) => {
      asked.push({ q, at: performance.now() });
      await new Promise<void>((resolve) => at(resolve, 300));
      return pinOf(q) as never;
    });
    const { got, ms } = await run(jobs('l', 50));
    expect(got.size).toBe(50);
    expect(ms).toBeLessThan(12_000);
    vi.unstubAllGlobals();
  });
});

describe('when TomTom refuses', () => {
  it('one 429 pauses everybody, and every address is still found', async () => {
    let refused = false;
    mode = (q) => (q === 'g3' && !refused ? ((refused = true), 429) : 'ok');
    const { got, complete } = await run(jobs('g', 8));
    expect(complete).toBe(true);
    expect([...got.values()].every((a) => a && a !== 'failed')).toBe(true);
    // Nobody starts for a second after the refusal, 300 ms after it was asked.
    const at = asked.find((c) => c.q === 'g3')!.at + 300;
    expect(asked.filter((c) => c.at > at && c.at < at + 1000)).toEqual([]);
  });

  it.each([
    ['429 on every call', () => 429 as const, 12, 12_000],
    ['no connection at all', () => 0 as const, 25, 6000],
  ])('%s: gives up quickly, for the whole file', async (_name, does, calls, ms) => {
    latency = 50;
    mode = does;
    const r = await run(jobs('h', 1000));
    expect(r.complete).toBe(false);
    expect(r.got.size).toBe(1000);
    expect(new Set(r.got.values())).toEqual(new Set(['failed']));
    expect(asked.length).toBeLessThanOrEqual(calls);
    expect(r.ms).toBeLessThan(ms);
  });

  it('finds them once it answers again', async () => {
    mode = () => 429;
    await run(jobs('i', 20));
    mode = () => 'ok';
    const { got, complete } = await run(jobs('i', 20));
    expect(complete).toBe(true);
    expect(got.get(19)).toEqual(pinOf('i19'));
  });
});

it('a closed window asks for nothing more, and what was already asked is kept', async () => {
  const c = new AbortController();
  const got: number[] = [];
  const done = lookup.runPinLookups(jobs('j', 100), c.signal, (key) => got.push(key));
  await vi.advanceTimersByTimeAsync(400);
  c.abort();
  const before = [...got];
  await vi.advanceTimersByTimeAsync(5000);
  await done;
  expect(got).toEqual(before);
  expect(asked).toHaveLength(2);
  expect(lookup.cachedPin('j1')).toEqual(pinOf('j1'));
});
