import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { PARTIAL_ASSIGN_ERROR, TasksProvider, useTasksStore } from '../TasksProvider';
import { ApiError, api } from '@/lib/api';

/** A selection longer than the server takes in one request (500 orders). */

const ids = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`);
const refused = (id: string) => ({ id, orderNo: `DRZ-${id}`, clientReference: null, code: 'X', message: 'no' });

function store() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const stale = vi.spyOn(qc, 'invalidateQueries');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>
      <TasksProvider>{children}</TasksProvider>
    </QueryClientProvider>
  );
  const refreshed = () => stale.mock.calls.map(([f]) => f?.queryKey?.[0]);
  return { refreshed, current: renderHook(() => useTasksStore(), { wrapper }).result };
}

beforeEach(() => {
  vi.spyOn(api, 'reference').mockResolvedValue({ clients: [], serviceLevels: [] } as never);
});
afterEach(() => vi.restoreAllMocks());

/** Calls `assign` and waits for its end: the error, or null. */
async function assign(s: ReturnType<typeof store>, list: string[]) {
  let error: unknown = null;
  act(() => s.current.current.assign(list, 'd1', (e) => (error = e)));
  await waitFor(() => expect(s.refreshed()).toContain('drivers'));
  return error as Error | null;
}

describe('bulk assign', () => {
  const answer = (part: string[], failed: string[] = []) =>
    ({ driverId: 'd1', assigned: part.filter((id) => !failed.includes(id)), failed: failed.map(refused) }) as never;

  it('goes in requests of 500', async () => {
    const send = vi.spyOn(api, 'assignBulk').mockImplementation(async (part) => answer(part));
    const s = store();
    expect(await assign(s, ids(1100))).toBeNull();
    expect(send.mock.calls.map(([part, driver]) => [part.length, driver])).toEqual([
      [500, 'd1'],
      [500, 'd1'],
      [100, 'd1'],
    ]);
    expect(send.mock.calls.flatMap(([part]) => part)).toEqual(ids(1100));
  });

  it('names five refused orders over all requests, and counts the rest', async () => {
    const no = ['c1', 'c2', 'c3', 'c4', 'c500', 'c501', 'c502'];
    vi.spyOn(api, 'assignBulk').mockImplementation(async (part) => answer(part, no.filter((id) => part.includes(id))));
    const error = await assign(store(), ids(600));
    expect(error?.name).toBe(PARTIAL_ASSIGN_ERROR);
    expect(error?.message).toBe(
      '593 of 600 assigned. Not assigned: DRZ-c1 (no); DRZ-c2 (no); DRZ-c3 (no); DRZ-c4 (no); DRZ-c500 (no); and 2 more',
    );
  });

  it('says how far it got when a later request fails', async () => {
    vi.spyOn(api, 'assignBulk').mockImplementation(async (part) => {
      if (part[0] !== 'c0') throw new TypeError('Failed to fetch');
      return answer(part);
    });
    const error = await assign(store(), ids(600));
    expect(error?.message).toBe(
      'only the first 500 of 600 orders were sent. No answer from the server. Check the connection and try again.',
    );
  });

  it('a first request that fails is told as it is', async () => {
    vi.spyOn(api, 'assignBulk').mockRejectedValue(new ApiError(409, 'DRIVER_OFF_SHIFT', 'Off shift'));
    expect((await assign(store(), ids(600)))?.message).toBe('Off shift');
  });
});

describe('bulk unassign', () => {
  it('goes in requests of 500 and answers as one', async () => {
    const send = vi.spyOn(api, 'unassignBulk').mockImplementation(async (part) => {
      const failed = part.includes('c501') ? [refused('c501')] : [];
      const unassigned = part.filter((id) => id !== 'c501');
      return { unassigned, failed, counts: { requested: part.length, unassigned: unassigned.length, failed: failed.length } };
    });
    const s = store();
    const res = await act(() => s.current.current.unassignMany(ids(600)));
    expect(send.mock.calls.map(([part]) => part.length)).toEqual([500, 100]);
    expect(res.counts).toEqual({ requested: 600, unassigned: 599, failed: 1 });
    expect(res.unassigned).toHaveLength(599);
    expect(res.failed).toEqual([refused('c501')]);
  });

  it('refreshes the lists also when a later request fails, because the first one went through', async () => {
    vi.spyOn(api, 'unassignBulk').mockImplementation(async (part) => {
      if (part[0] !== 'c0') throw new TypeError('Failed to fetch');
      return { unassigned: part, failed: [], counts: { requested: 500, unassigned: 500, failed: 0 } };
    });
    const s = store();
    await act(() => expect(s.current.current.unassignMany(ids(600))).rejects.toThrow('only the first 500 of 600'));
    expect(s.refreshed()).toEqual(expect.arrayContaining(['consignments', 'drivers', 'routes']));
  });
});
