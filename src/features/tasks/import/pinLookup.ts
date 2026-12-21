/**
 * Looks up a pin for each row, ONE AT A TIME.
 *
 * Measured on a real 36-row manifest: four lookups in parallel drew HTTP 429
 * from TomTom, so the queue is strictly sequential with a short gap between
 * requests. It uses the address-only `geocodeAddress` rather than the fuzzy
 * picker search, which pinned several stops to the street's centroid.
 *
 *  - 429 → back off 1 s, 2 s, 4 s and retry (at most 3 retries);
 *  - any other failure, including a request still unanswered after 10 s → retry once after 1 s;
 *  - still failing → no pin (not cached, so a later run may still find it).
 *
 * A lookup that simply finds nothing is an answer (`null`) and is cached by
 * query text for the life of the dialog, as is every pin found, so stepping
 * back to Match and forward again does not pay for the same addresses twice.
 */
import { GeocodeHttpError, geocodeAddress } from '@/lib/geocode';
import type { AddressSuggestion } from '@/lib/geocode';
import type { Pin } from './parseSheet';

const GAP_MS = 250;
const BACKOFF_429_MS = [1000, 2000, 4000];
const RETRY_OTHER_MS = 1000;
/** One hung request must not stall the whole queue; a timeout counts as an ordinary failure. */
const REQUEST_TIMEOUT_MS = 10_000;

export const pinFromSuggestion = (s: AddressSuggestion): Pin => ({
  line1: s.line1,
  city: s.city,
  province: s.province,
  postcode: s.postcode,
  lat: s.lat,
  lng: s.lng,
});

class Aborted extends Error {}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = window.setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        window.clearTimeout(t);
        resolve();
      },
      { once: true },
    );
  });
}

async function lookupOne(query: string, signal: AbortSignal, cache: Map<string, Pin | null>): Promise<Pin | null> {
  const q = query.trim();
  if (!q) return null;
  const hit = cache.get(q);
  if (hit !== undefined) return hit;

  let throttled = 0;
  let otherFailures = 0;
  for (;;) {
    try {
      const found = await geocodeAddress(q, AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]));
      const pin = found ? pinFromSuggestion(found) : null;
      cache.set(q, pin);
      return pin;
    } catch (e) {
      // Only the dialog's own signal means stop. A timeout (TimeoutError) is
      // just a failed lookup: retried once below, then no pin.
      if (signal.aborted) throw new Aborted();
      let delay: number | null = null;
      if (e instanceof GeocodeHttpError && e.status === 429) {
        if (throttled < BACKOFF_429_MS.length) delay = BACKOFF_429_MS[throttled++]!;
      } else if (otherFailures++ === 0) {
        delay = RETRY_OTHER_MS;
      }
      if (delay === null) return null;
      await wait(delay, signal);
      if (signal.aborted) throw new Aborted();
    }
  }
}

/**
 * Runs every job in order, reporting each answer as it lands. Resolves when
 * all are done or the signal aborts; never rejects.
 */
export async function runPinLookups(
  jobs: Array<{ key: number; query: string }>,
  signal: AbortSignal,
  cache: Map<string, Pin | null>,
  onResult: (key: number, pin: Pin | null) => void,
): Promise<void> {
  let calledProvider = false;
  for (const job of jobs) {
    if (signal.aborted) return;
    const q = job.query.trim();
    const needsCall = q !== '' && !cache.has(q);
    // Space out real requests only; cached and empty queries answer at once.
    if (needsCall && calledProvider) {
      await wait(GAP_MS, signal);
      if (signal.aborted) return;
    }
    try {
      const pin = await lookupOne(job.query, signal, cache);
      if (needsCall) calledProvider = true;
      if (!signal.aborted) onResult(job.key, pin);
    } catch (e) {
      if (signal.aborted || e instanceof Aborted) return;
      // Anything unexpected: no pin, and keep going — a stuck row would hold Create back forever.
      onResult(job.key, null);
    }
  }
}

/** A cached answer for a query, if one exists (undefined = not looked up yet). */
export function cachedPin(query: string, cache: Map<string, Pin | null>): Pin | null | undefined {
  const q = query.trim();
  if (!q) return null;
  return cache.get(q);
}
