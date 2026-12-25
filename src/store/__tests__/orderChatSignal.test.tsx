import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { DispatchRealtimeProvider } from '../DispatchRealtimeProvider';
import type { DispatchChange, OrderChatChange } from '@/lib/mapRealtime';

/** What a message in an order's chat makes the console read again. A message changes no order. */

type Handlers = {
  onChange: (c: DispatchChange) => void;
  onChatChange: (c: OrderChatChange) => void;
  onSubscribed: () => void;
};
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

const LIST = ['consignments'];
const ORDER = ['consignment', 'a'];
const CHAT = ['order-chat', 'a'];
const UPDATES = ['alert-updates'];
/** Untouched by any message: the map, the routes, the order's files, and everything of another order. */
const REST = [
  ['consignments', 'map', {}],
  ['drivers', 'map'],
  ['routes', 'driver', 'd'],
  ['consignment', 'a', 'documents'],
  ['pod', 'a'],
  ['consignment-notes', 'a'],
  ['consignment', 'b'],
  ['order-chat', 'b'],
];

/** One open query per key; each read takes `ms`. Counts the reads since the last `reset`. */
function open(keys: readonly (readonly unknown[])[], ms = 100) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const read = vi.fn((_key: string) => new Promise((r) => setTimeout(() => r('x'), ms)));
  function Watch({ k }: { k: readonly unknown[] }) {
    useQuery({ queryKey: k, queryFn: () => read(JSON.stringify(k)) });
    return null;
  }
  render(
    <QueryClientProvider client={qc}>
      <DispatchRealtimeProvider>
        {keys.map((k) => (
          <Watch key={JSON.stringify(k)} k={k} />
        ))}
      </DispatchRealtimeProvider>
    </QueryClientProvider>,
  );
  const reads = (k: readonly unknown[]) => read.mock.calls.filter(([key]) => key === JSON.stringify(k)).length;
  return { reads };
}

describe('a signal about an order chat', () => {
  it.each([
    ['driver', 'the badge, the pop-up and the open thread', [2, 2, 2, 2]],
    ['staff', 'the open thread alone', [1, 1, 1, 2]],
    ['read', 'the badge and the pop-up, not the thread', [2, 2, 2, 1]],
  ] as const)('%s refreshes %s, and never the map', async (op, _what, expected) => {
    const { reads } = open([LIST, ORDER, UPDATES, CHAT, ...REST]);
    await later(100);
    handlers!.onChatChange({ id: 'a', op });
    await later(1000);
    expect([LIST, ORDER, UPDATES, CHAT].map(reads)).toEqual(expected);
    expect(REST.map(reads)).toEqual(REST.map(() => 1));
  });

  it('a burst of messages reads the list once', async () => {
    const { reads } = open([LIST, CHAT]);
    await later(100);
    for (let i = 0; i < 5; i++) handlers!.onChatChange({ id: 'a', op: 'driver' });
    await later(1000);
    expect([LIST, CHAT].map(reads)).toEqual([2, 2]);
  });

  it('a message during a refresh is not lost, and does not restart that read', async () => {
    const MAP = ['consignments', 'map', {}];
    const { reads } = open([LIST, MAP], 3000);
    await later(3000);
    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(700); // the list is being read
    handlers!.onChatChange({ id: 'a', op: 'driver' });
    await later(10_000);
    // Once for the order, once for the message; the map only for the order.
    expect(reads(LIST)).toBe(3);
    expect(reads(MAP)).toBe(2);
  });

  it('an order change during a chat refresh still refreshes the map', async () => {
    const MAP = ['consignments', 'map', {}];
    const { reads } = open([LIST, MAP], 3000);
    await later(3000);
    handlers!.onChatChange({ id: 'a', op: 'driver' });
    await later(700);
    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(700);
    handlers!.onChatChange({ id: 'a', op: 'driver' });
    await later(10_000);
    expect(reads(MAP)).toBe(2);
  });
});

describe('an order change', () => {
  it('reads that order’s open chat again: a new driver or status can close it', async () => {
    const { reads } = open([CHAT, ['order-chat', 'b']]);
    await later(100);
    handlers!.onChange({ id: 'a', op: 'upsert' });
    await later(1000);
    expect([CHAT, ['order-chat', 'b']].map(reads)).toEqual([2, 1]);

    act(() => handlers!.onSubscribed());
    await later(1000);
    expect([CHAT, ['order-chat', 'b']].map(reads)).toEqual([3, 2]);
  });
});
