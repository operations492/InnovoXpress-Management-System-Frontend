import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { singleFlight } from '../singleFlight';

/** Each run is ended by hand, in any order. */
let runs: { end: () => void; fail: () => void }[];
const job = vi.fn(
  () =>
    new Promise<void>((resolve, reject) => {
      runs.push({ end: resolve, fail: () => reject(new Error('down')) });
    }),
);
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  runs = [];
  job.mockClear();
});
afterEach(() => vi.useRealTimers());

describe('singleFlight', () => {
  it('starts at once when nothing is running', async () => {
    const ask = singleFlight(job);
    ask();
    expect(job).toHaveBeenCalledTimes(1);
    runs[0]!.end();
    await settle();
    expect(job).toHaveBeenCalledTimes(1);
    ask();
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('runs exactly once more, however often it is asked during a run', async () => {
    const ask = singleFlight(job);
    ask();
    ask();
    ask();
    ask();
    expect(job).toHaveBeenCalledTimes(1);
    runs[0]!.end();
    await settle();
    expect(job).toHaveBeenCalledTimes(2);
    runs[1]!.end();
    await settle();
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('a run that fails does not hold back the next one', async () => {
    const ask = singleFlight(job);
    ask();
    ask();
    runs[0]!.fail();
    await settle();
    expect(job).toHaveBeenCalledTimes(2);
  });

  it('gives up on a run that never ends, without waiting to be asked again', async () => {
    const ask = singleFlight(job, 30_000);
    ask();
    ask();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(job).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(job).toHaveBeenCalledTimes(2);

    // Its late end is not the end of the run that took over.
    ask();
    runs[0]!.end();
    await settle();
    expect(job).toHaveBeenCalledTimes(2);
    runs[1]!.end();
    await settle();
    expect(job).toHaveBeenCalledTimes(3);
  });

  it('starts at once after a sleep, during which the clock went on and the timers did not', () => {
    const ask = singleFlight(job, 30_000);
    ask();
    vi.setSystemTime(Date.now() + 60 * 60_000);
    ask();
    expect(job).toHaveBeenCalledTimes(2);
  });
});
