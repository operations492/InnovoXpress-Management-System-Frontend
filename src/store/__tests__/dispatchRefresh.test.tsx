import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { DispatchRealtimeProvider } from '../DispatchRealtimeProvider';
import type { DispatchChange } from '@/lib/mapRealtime';

/** What a change signal makes the console read again, and how often while a bulk job runs. */

type Handlers = { onChange: (c: DispatchChange) => void; onSubscribed: () => void };
let handlers: Handlers | null = null;
vi.mock('@/lib/mapRealtime', () => ({
  subscribeToDispatch: (h: Handlers) => {
    handlers = h;
    return () => {};
  },
}));
vi.mock('@/state/AuthProvider', () => ({
  useAuth: () => ({ user: { role: 'operator' } }),
}));

const later = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  handlers = null;
  return () => vi.useRealTimers();
});

/** One open query per key; its read takes `ms` and answers with what `now` said when it started. */
function open(keys: readonly unknown[][], ms = 100, now: () => unknown = () => 'x') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const read = vi.fn((_key: string) => {
    const value = now();
    return new Promise((r) => setTimeout(() => r(value), ms));
  });
  function Watch({ k }: { k: readonly unknown[] }) {
    useQuery({ queryKey: k, queryFn: () => read(JSON.stringify(k)) });
    return null;
  }
  const ui: ReactNode = keys.map((k) => <Watch key={JSON.stringify(k)} k={k} />);
  render(
    <QueryClientProvider client={qc}>
      <DispatchRealtimeProvider>{ui}</DispatchRealtimeProvider>
    </QueryClientProvider>,
  );
  const reads = (k: readonly unknown[]) => read.mock.calls.filter(([key]) => key === JSON.stringify(k)).length;
  return { qc, reads };
}

const LIST = ['consignments'];

describe('one refresh at a time', () => {
  it('reads the list once more when a change lands during a refresh, and only once', async () => {
    let version = 1;
    const { qc, reads } = open([LIST], 3000, () => version);
    await later(3000);
    expect(reads(LIST)).toBe(1);

    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(700); // the refresh is on its way, and read what was there
    version = 2;
    handlers!.onChange({ id: 'b', op: 'upsert' });
    await later(700);
    handlers!.onChange({ id: 'c', op: 'upsert' });
    await later(10_000);
    expect(reads(LIST)).toBe(3);
    expect(qc.getQueryData(LIST)).toBe(2);
  });

  it('keeps the list moving while changes never stop', async () => {
    let version = 0;
    const { qc, reads } = open([LIST], 3000, () => ++version);
    await later(3000);
    for (let i = 0; i < 100; i++) {
      handlers!.onChange({ id: `o${i}`, op: 'upsert' });
      await later(200);
    }
    // 20 s of changes: a restarted read would never have finished.
    expect(qc.getQueryData(LIST)).toBeGreaterThanOrEqual(5);
    expect(reads(LIST)).toBeLessThanOrEqual(8);
  });

  it('a change during the very first load is not lost', async () => {
    let version = 1;
    const { qc, reads } = open([LIST], 5000, () => version);
    await later(100);
    version = 2;
    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(20_000);
    expect(qc.getQueryData(LIST)).toBe(2);
    expect(reads(LIST)).toBe(2);
  });
});

describe('a signal about several orders', () => {
  const A = ['consignment', 'a'];
  const B = ['consignment', 'b'];
  const POD_B = ['pod', 'b'];
  const NOTES_B = ['consignment-notes', 'b'];
  const Z = ['consignment', 'z'];

  it('reads every open one it names again, and no other', async () => {
    const { qc, reads } = open([A, B, POD_B, NOTES_B, Z]);
    qc.setQueryData(['consignment-quotes', 'b'], 'x');
    qc.setQueryData(['consignment-quotes', 'z'], 'x');
    await later(100);
    handlers!.onChange({ id: 'a', op: 'upsert', ids: ['a', 'b'] });
    await later(1000);
    expect([A, B, POD_B, NOTES_B, Z].map(reads)).toEqual([2, 2, 2, 2, 1]);
    expect(qc.getQueryState(['consignment-quotes', 'b'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['consignment-quotes', 'z'])?.isInvalidated).toBe(false);
  });

  it('one order is as before', async () => {
    const { reads } = open([A, B]);
    await later(100);
    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(1000);
    expect([A, B].map(reads)).toEqual([2, 1]);
  });

  it('above 50 orders, every open one is read again', async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `n${i}`);
    const { reads } = open([Z]);
    await later(100);
    handlers!.onChange({ id: 'n0', op: 'upsert', ids: ids.slice(0, 50) });
    await later(1000);
    expect(reads(Z)).toBe(1);
    handlers!.onChange({ id: 'n0', op: 'upsert', ids });
    await later(1000);
    expect(reads(Z)).toBe(2);
  });

  it('never repeats a paid Google call, and does refresh the map, the routes and today’s updates', async () => {
    const paid = [
      ['consignments', 'nearest-drivers', 'a'],
      ['consignments', 'driver-route', 'a', 'd'],
    ];
    const free = [['consignments', 'map', {}], ['drivers', 'map'], ['routes', 'driver', 'd'], ['alert-updates']];
    const { reads } = open([...paid, ...free]);
    await later(100);
    handlers!.onChange({ id: 'a', op: 'upsert', ids: ['a', 'b'] });
    await later(1000);
    act(() => handlers!.onSubscribed());
    await later(1000);
    expect(paid.map(reads)).toEqual([1, 1]);
    expect(free.map(reads)).toEqual([3, 3, 3, 3]);
  });
});
