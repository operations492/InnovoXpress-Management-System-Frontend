/**
 * Address → pin for the Excel import, at the speed TomTom allows.
 *
 * One request starts every 220 ms and they may overlap (measured: 20 of 20
 * answered). A burst does not work: four at once drew HTTP 429. It uses the
 * address-only `geocodeAddress` rather than the fuzzy picker search, which
 * pinned several stops to the street's centroid.
 *
 * The pace, the answers and the requests in progress belong to the page, not to
 * a window: the Review step and the background lookups of orders already created
 * (pinBacklog.ts) run side by side without asking twice or going any faster.
 *
 *  - 429 → everybody pauses 1 s, then 2 s, then 4 s; a 429 after that is a failure;
 *  - any other failure, including no answer within 10 s → once more after 1 s;
 *  - still nothing → 'failed', which is NOT "no match" and is never remembered,
 *    so Retry can still find it.
 *
 * Browsers slow the timers of a hidden tab, in the end to one a minute, and an
 * import is just the moment to go and do something else. A worker's timers keep
 * their time, so a hidden tab waits on those.
 */
import { GeocodeHttpError, geocodeAddress } from '@/lib/geocode';
import type { AddressSuggestion } from '@/lib/geocode';
import type { Pin } from './parseSheet';

const START_EVERY_MS = 220;
const BACKOFF_429_MS = [1000, 2000, 4000];
const RETRY_OTHER_MS = 1000;
/** One hung request must not stall the rest; a timeout counts as an ordinary failure. */
const REQUEST_TIMEOUT_MS = 10_000;
/** A slow TomTom must not pile up requests without end. */
const MAX_OPEN = 10;
/** This many failures in a row: TomTom is down or the day's quota is spent, so stop asking. */
const GIVE_UP_AFTER = 5;

/** null = TomTom answered and nothing matches; 'failed' = it never gave an answer. */
export type PinAnswer = Pin | null | 'failed';

const answers = new Map<string, Pin | null>();
const asking = new Map<string, Promise<PinAnswer>>();
/** Moments on the page's own clock: the computer's may be set back while lookups run. */
let nextStart = 0;
let pausedUntil = 0;
/** 429 pauses since TomTom last answered. Shared: the limit is on the key, not on one address. */
let pauses = 0;

const now = () => performance.now();

export const pinFromSuggestion = (s: AddressSuggestion): Pin => ({
  line1: s.line1,
  city: s.city,
  province: s.province,
  postcode: s.postcode,
  lat: s.lat,
  lng: s.lng,
});

const CLOCK = 'onmessage = (e) => setTimeout(() => postMessage(e.data[0]), e.data[1])';
let clock: Worker | undefined;
let sleeps = 0;

/** On time in a hidden tab too. The page's own timer always runs beside the worker's: whichever is first. */
export const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
    if (!document.hidden || typeof Worker === 'undefined') return;
    const worker = (clock ??= new Worker(URL.createObjectURL(new Blob([CLOCK]))));
    const id = ++sleeps;
    worker.addEventListener('message', function rang(e: MessageEvent<number>) {
      if (e.data !== id) return;
      worker.removeEventListener('message', rang);
      resolve();
    });
    worker.postMessage([id, ms]);
  });

/** Waits for this page's next start slot. Re-checked on waking, because a 429 may have moved it. */
async function takeTurn(): Promise<void> {
  for (let left = nextStart - now(); left > 0; left = nextStart - now()) await sleep(left);
  nextStart = now() + START_EVERY_MS;
}

/** One address, retries included. The caller has already taken the first turn. Never rejects. */
async function ask(q: string): Promise<PinAnswer> {
  let otherFailures = 0;
  for (;;) {
    try {
      const found = await geocodeAddress(q, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
      const pin = found ? pinFromSuggestion(found) : null;
      answers.set(q, pin);
      pauses = 0;
      return pin;
    } catch (e) {
      if (e instanceof GeocodeHttpError && e.status === 429) {
        // Requests already on their way when the first 429 landed join that pause.
        if (now() >= pausedUntil) {
          const pause = BACKOFF_429_MS[pauses];
          if (pause === undefined) return 'failed';
          pauses += 1;
          pausedUntil = now() + pause;
          nextStart = Math.max(nextStart, pausedUntil);
        }
      } else {
        if (otherFailures++ > 0) return 'failed';
        await sleep(RETRY_OTHER_MS);
      }
      await takeTurn();
    }
  }
}

/** A remembered answer for a query, if there is one (undefined = not looked up yet). */
export function cachedPin(query: string): Pin | null | undefined {
  const q = query.trim();
  return q ? answers.get(q) : null;
}

/** The answer already here, the request already on its way, or a new one. */
function pinFor(q: string): Promise<PinAnswer> {
  const known = cachedPin(q);
  if (known !== undefined) return Promise.resolve(known);
  let p = asking.get(q);
  if (!p) {
    p = ask(q).finally(() => asking.delete(q));
    asking.set(q, p);
  }
  return p;
}

/**
 * Looks up every job, reporting each answer as it lands. Never rejects. Resolves
 * to false when it gave up (the jobs left over are reported 'failed'), else true.
 * An abort stops new requests; the few already on their way finish and are remembered.
 *
 * Jobs with the same address are one lookup, and one failure: counted per row, a
 * few parcels for one dock would look like an outage.
 */
export async function runPinLookups(
  jobs: Array<{ key: number; query: string }>,
  signal: AbortSignal,
  onResult: (key: number, answer: PinAnswer) => void,
): Promise<boolean> {
  const keysOf = new Map<string, number[]>();
  for (const { key, query } of jobs) {
    const q = query.trim();
    const same = keysOf.get(q);
    if (same) same.push(key);
    else keysOf.set(q, [key]);
  }
  const open = new Set<Promise<void>>();
  let failedInARow = 0;
  let gaveUp = false;
  for (const [q, keys] of keysOf) {
    if (signal.aborted) return true;
    const report = (answer: PinAnswer) => keys.forEach((key) => onResult(key, answer));
    const known = cachedPin(q);
    if (known !== undefined) {
      report(known);
      continue;
    }
    if (open.size >= MAX_OPEN) await Promise.race(open);
    gaveUp ||= failedInARow >= GIVE_UP_AFTER;
    if (gaveUp) {
      report('failed');
      continue;
    }
    if (!asking.has(q)) await takeTurn();
    if (signal.aborted) return true;
    const p: Promise<void> = pinFor(q).then((answer) => {
      open.delete(p);
      failedInARow = answer === 'failed' ? failedInARow + 1 : 0;
      if (!signal.aborted) report(answer);
    });
    open.add(p);
  }
  await Promise.all(open);
  return !gaveUp;
}
