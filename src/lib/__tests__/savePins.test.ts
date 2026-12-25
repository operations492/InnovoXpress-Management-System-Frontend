import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { supabase } from '../supabase';
import { ordersWaiting, queuePins, startPinBacklog } from '@/features/tasks/import/pinBacklog';

/*
 * Saving the pins of an import is the one request nobody waits for on screen. One
 * that never answers would hold its block, and every later one, until a reload.
 */

const answer = (body: object) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });

/** Like the browser: no answer at all, unless the caller stops waiting. */
const silence = (init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
  });

const request = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const before = globalThis.fetch;

beforeEach(() => {
  window.localStorage.clear();
  vi.useFakeTimers();
  request.mockReset();
  globalThis.fetch = request as never;
});
afterEach(() => {
  globalThis.fetch = before;
  vi.useRealTimers();
});

const PIN = { line1: '1 King St', city: 'Toronto', province: 'ON', postcode: 'M5H 1A1', lat: 43, lng: -79 };

describe('api.savePins', () => {
  it('gives up after a minute without an answer', async () => {
    request.mockImplementation((_url, init) => silence(init));
    const failed = vi.fn();
    void api.savePins([{ id: 'a', pin: { lat: 43, lng: -79 } }]).catch(failed);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('also when it is the session that hangs, before anything is sent', async () => {
    vi.mocked(supabase.auth.getSession).mockImplementationOnce(() => new Promise(() => {}));
    const failed = vi.fn();
    void api.savePins([{ id: 'a', pin: { lat: 43, lng: -79 } }]).catch(failed);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(request).not.toHaveBeenCalled();
  });

  it('gives the answer back as before', async () => {
    request.mockResolvedValue(answer({ updated: ['a'], skipped: ['b'] }));
    const pins = [{ id: 'a', pin: { lat: 43, lng: -79 }, province: 'ON', postcode: 'M5H 1A1' }];
    expect(await api.savePins(pins)).toEqual({ updated: ['a'], skipped: ['b'] });
    const [url, init] = request.mock.calls[0]!;
    expect(url).toContain('/api/consignments/pins-bulk');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ pins });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('so one silent request does not hold the blocks behind it', async () => {
    request.mockImplementationOnce((_url, init) => silence(init));
    request.mockImplementation(async () => answer({ updated: [], skipped: [] }));
    const stop = startPinBacklog();
    queuePins(Array.from({ length: 60 }, (_, i) => ({ id: `a${i}`, query: `${i} St`, pin: PIN })));
    await vi.advanceTimersByTimeAsync(50_000);
    expect(request).toHaveBeenCalledTimes(1);
    expect(ordersWaiting().size).toBe(60);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(ordersWaiting().size).toBe(0);
    stop();
  });
});
