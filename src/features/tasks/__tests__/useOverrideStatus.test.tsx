import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api';
import type { OverrideResultDto, OverrideStatusInput } from '@/lib/api';
import { makeTask } from '@/test/factory';
import { groupOrders, useOverrideStatus } from '../hooks/useOverrideStatus';

/** `n` orders of one driver ('' = nobody's). */
const ordersOf = (driverId: string, n: number) =>
  Array.from({ length: n }, (_, i) =>
    makeTask({ id: `${driverId || 'none'}-${i}`, orderNo: `NO-${driverId || 'none'}-${i}`, driverId }),
  );

const ask = (tasks: { id: string }[], extra: Partial<OverrideStatusInput> = {}): OverrideStatusInput => ({
  consignmentIds: tasks.map((t) => t.id),
  status: 'DELIVERED',
  reason: 'Checked by phone',
  ...extra,
});

/** The server saying yes to everything it was sent. */
const allUpdated = (input: OverrideStatusInput): OverrideResultDto => ({
  status: input.status,
  updated: input.consignmentIds,
  skipped: [],
  failed: [],
  counts: {
    requested: input.consignmentIds.length,
    updated: input.consignmentIds.length,
    skipped: 0,
    failed: 0,
  },
});

describe('groupOrders', () => {
  it('packs drivers into requests of about 50 without splitting any of them', () => {
    const tasks = ['a', 'b', 'c', 'd', 'e'].flatMap((d) => ordersOf(d, 20));
    const groups = groupOrders(ask(tasks), tasks);

    expect(groups.map((g) => g.length)).toEqual([40, 40, 20]);
    for (const d of ['a', 'b', 'c', 'd', 'e']) {
      expect(groups.filter((g) => g.some((id) => id.startsWith(`${d}-`)))).toHaveLength(1);
    }
    expect(groups.flat().sort()).toEqual(tasks.map((t) => t.id).sort());
  });

  it('keeps one driver together up to 200, and splits only above that', () => {
    const upTo = ordersOf('a', 200);
    expect(groupOrders(ask(upTo), upTo).map((g) => g.length)).toEqual([200]);

    const over = ordersOf('a', 201);
    expect(groupOrders(ask(over), over).map((g) => g.length)).toEqual([200, 1]);
  });

  it('splits orders nobody is told about anywhere', () => {
    const tasks = ordersOf('', 120);
    expect(groupOrders(ask(tasks, { status: 'CANCELLED' }), tasks).map((g) => g.length)).toEqual([50, 50, 20]);
  });

  it('counts an order without a driver as one of the driver it is about to get', () => {
    const tasks = [...ordersOf('a', 45), ...ordersOf('b', 30), ...ordersOf('', 20)];
    const groups = groupOrders(ask(tasks, { driverId: 'b' }), tasks);

    expect(groups.map((g) => g.length)).toEqual([45, 50]);
    expect(groups[1]?.filter((id) => id.startsWith('none-'))).toHaveLength(20);
  });

  it('sends one request when one driver takes them all', () => {
    const tasks = [...ordersOf('a', 60), ...ordersOf('b', 60), ...ordersOf('', 60)];
    const groups = groupOrders(ask(tasks, { driverId: 'c', driverForAll: true }), tasks);
    expect(groups.map((g) => g.length)).toEqual([180]);
  });

  it('sends an order once however often it is named, and one it knows nothing about', () => {
    expect(groupOrders({ ...ask([]), consignmentIds: ['x', 'x', 'y'] }, [])).toEqual([['x', 'y']]);
  });
});

describe('useOverrideStatus', () => {
  let client: QueryClient;
  const run = () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(() => useOverrideStatus(), { wrapper }).result.current;
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    client = new QueryClient();
  });

  it('merges the answers of every request and reports progress after each', async () => {
    const tasks = [...ordersOf('a', 40), ...ordersOf('b', 40)];
    const send = vi.spyOn(api, 'overrideStatus').mockImplementation(async (input) => {
      const [first, second, ...rest] = input.consignmentIds;
      return {
        ...allUpdated(input),
        updated: rest,
        skipped: [first as string],
        failed: [{ id: second as string, orderNo: null, code: 'DRIVER_REQUIRED', message: 'Pick a driver' }],
      };
    });
    const seen: string[] = [];

    const res = await run()(ask(tasks, { useEarlierProofs: true }), tasks, (d, t) => seen.push(`${d}/${t}`));

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      status: 'DELIVERED',
      reason: 'Checked by phone',
      useEarlierProofs: true,
    });
    expect(seen).toEqual(['0/80', '40/80', '80/80']);
    expect(res.counts).toEqual({ requested: 80, updated: 76, skipped: 2, failed: 2 });
    expect(res.failed.map((f) => f.id)).toEqual(['a-1', 'b-1']);
  });

  it('goes on when a later request fails, and lists its orders as failed', async () => {
    const tasks = [...ordersOf('a', 40), ...ordersOf('b', 40), ...ordersOf('c', 40)];
    vi.spyOn(api, 'overrideStatus').mockImplementation(async (input) => {
      if (input.consignmentIds.includes('b-0')) throw new ApiError(502, 'REQUEST_FAILED', 'Request failed (502)');
      return allUpdated(input);
    });

    const res = await run()(ask(tasks), tasks);

    expect(res.counts).toEqual({ requested: 120, updated: 80, skipped: 0, failed: 40 });
    expect(res.failed[0]).toEqual({
      id: 'b-0',
      orderNo: 'NO-b-0',
      code: 'REQUEST_FAILED',
      message: 'Request failed (502)',
    });
  });

  it('rejects, and sends nothing more, when the first request fails', async () => {
    const tasks = [...ordersOf('a', 40), ...ordersOf('b', 40)];
    const send = vi.spyOn(api, 'overrideStatus').mockRejectedValue(new ApiError(403, 'FORBIDDEN', 'Not allowed'));

    await expect(run()(ask(tasks), tasks)).rejects.toThrow('Not allowed');
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('refreshes everything that shows the orders, also after a failure', async () => {
    const [task] = ordersOf('a', 1);
    const keys = [
      ['consignments'],
      ['consignment', 'a-0'],
      ['pod', 'a-0'],
      ['consignment-notes', 'a-0'],
      ['consignment-quotes', 'a-0'],
      ['routes', 'me'],
      ['drivers'],
      ['invoice', 'inv1'],
    ];
    const stale = () => keys.filter((k) => client.getQueryState(k)?.isInvalidated);

    vi.spyOn(api, 'overrideStatus').mockImplementation(async (input) => allUpdated(input));
    for (const k of keys) client.setQueryData(k, {});
    await run()(ask([task!]), [task!]);
    expect(stale()).toEqual(keys);

    vi.spyOn(api, 'overrideStatus').mockRejectedValue(new TypeError('Failed to fetch'));
    for (const k of keys) client.setQueryData(k, {});
    expect(stale()).toEqual([]);
    await expect(run()(ask([task!]), [task!])).rejects.toThrow();
    expect(stale()).toEqual(keys);
  });
});
