/**
 * Pins for imported orders that were created before their address was found.
 *
 * It lives outside the import window, so closing that window stops nothing: the
 * runner is started once per signed-in page (PinBacklogRunner in providers.tsx).
 * What is left is kept in localStorage, so a closed browser resumes the next time
 * the console opens on this computer.
 *
 * Orders are saved in blocks, once every address of the block has an answer: one
 * request, one change signal. The server fills only orders that still have no pin,
 * so a pin set by a person is never overwritten and saving twice is harmless.
 *
 * Nothing on screen says that a pin is still missing once the window is closed, so
 * whatever is left after a pass is tried again by itself, for as long as it is kept.
 */
import { ApiError, api } from '@/lib/api';
import { addPinBlock, readPinBlocks, setPinBlock } from './importStorage';
import type { PinJob } from './importStorage';
import type { Pin } from './parseSheet';
import { runPinLookups, sleep } from './pinLookup';
import { chunk } from './reviewModel';

/** About 11 s of lookups. Every save makes every open console read its list again, so not one by one. */
const SAVE_TOGETHER = 50;
/** No answer to a save, which on a poor connection means little: again soon, before leaving it for later. */
const SAVE_AGAIN_MS = [2000, 10_000];
/** The wait before what is left is tried again. It doubles while nothing comes of it: TomTom's day is not endless. */
const AGAIN_AFTER_MS = 10 * 60_000;
const AGAIN_AT_MOST_MS = 160 * 60_000;

let session: AbortSignal | null = null;
let queued = false;
let tail: Promise<void> = Promise.resolve();
let again = 0;
let pause = AGAIN_AFTER_MS;

async function save(found: Map<string, Pin>, signal: AbortSignal): Promise<'saved' | 'refused' | 'no answer'> {
  const pins = [...found].map(([id, p]) => ({
    id,
    pin: { lat: p.lat, lng: p.lng },
    // Fills these only where the file had none; the postcode decides the price zone.
    province: p.province || undefined,
    postcode: p.postcode || undefined,
  }));
  for (let i = 0; ; i++) {
    try {
      await api.savePins(pins);
      return 'saved';
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) return 'refused';
      const wait = SAVE_AGAIN_MS[i];
      if (wait === undefined) return 'no answer';
      await sleep(wait);
      if (signal.aborted) return 'no answer';
    }
  }
}

/**
 * Two tabs at once would look up the same addresses and break TomTom's pace. Held for one block at a
 * time, so the other tabs get their turn in between. Not offered over plain http.
 */
const oneTabAtATime = <T,>(signal: AbortSignal, work: () => Promise<T>): Promise<T> =>
  'locks' in navigator
    ? (navigator.locks.request('innovo.import.pins', { signal }, work) as Promise<T>)
    : work();

/** Goes once through everything that waits, and arranges the next try for what is left. */
async function pass(signal: AbortSignal): Promise<void> {
  window.clearTimeout(again);
  const done = new Set<string>();
  let left = false;
  let progress = false;

  /** The next block. False when there is none, or nobody answers and the others need not be tried. */
  const next = async (): Promise<boolean> => {
    const block = readPinBlocks().find((b) => !done.has(b.key));
    if (!block) return false;
    done.add(block.key);
    const found = new Map<string, Pin>();
    const failed: PinJob[] = [];
    const toFind: PinJob[] = [];
    for (const job of block.jobs) {
      if (job.pin) found.set(job.id, job.pin);
      else toFind.push(job);
    }
    const tomtomAnswers = await runPinLookups(
      toFind.map((job, key) => ({ key, query: job.query })),
      signal,
      (key, answer) => {
        const job = toFind[key]!;
        if (answer === 'failed') failed.push(job);
        else if (answer) found.set(job.id, answer);
      },
    );
    // Stopped half-way: the block stays whole and is done again next time.
    if (signal.aborted) return false;
    const result = found.size ? await save(found, signal) : 'saved';
    const keep = result === 'saved' ? failed : block.jobs;
    setPinBlock(block, keep);
    changed();
    left ||= keep.length > 0;
    progress ||= keep.length < block.jobs.length;
    // A refusal is about this block, or is over by the next try: the ones behind it still go.
    return tomtomAnswers && result !== 'no answer';
  };
  while (await oneTabAtATime(signal, next));

  if (progress) pause = AGAIN_AFTER_MS;
  if (!left) return;
  again = window.setTimeout(() => {
    pause = Math.min(pause * 2, AGAIN_AT_MOST_MS);
    run();
  }, pause);
}

function run(): void {
  if (queued) return;
  queued = true;
  tail = tail
    .then(async () => {
      queued = false; // from here on, failed lookups need another pass
      // Read here, not when the run was asked for: somebody may have signed out and in again.
      const signal = session;
      if (signal && !signal.aborted) await pass(signal);
    })
    .catch(() => undefined); // signed out while waiting for the lock
}

/** Go through what is waiting, failed lookups included. Call it as often as you like. */
export function kickPinBacklog(): void {
  pause = AGAIN_AFTER_MS;
  run();
}

/** Orders just created without a pin. */
export function queuePins(jobs: PinJob[]): void {
  if (!jobs.length) return;
  for (const part of chunk(jobs, SAVE_TOGETHER)) addPinBlock(part);
  changed();
  kickPinBacklog();
}

/** Runs until the returned function is called (sign-out). */
export function startPinBacklog(): () => void {
  const c = new AbortController();
  session = c.signal;
  kickPinBacklog();
  return () => c.abort();
}

/* --------------------------------------------- for the window, while it is open */

let waiting: ReadonlySet<string> | null = null;
const watchers = new Set<() => void>();

function changed(): void {
  waiting = null;
  watchers.forEach((tell) => tell());
}

/** The orders whose pin the server does not have yet. The same set until something changes. */
export const ordersWaiting = (): ReadonlySet<string> =>
  (waiting ??= new Set(readPinBlocks().flatMap((b) => b.jobs.map((j) => j.id))));

/** Calls back whenever `ordersWaiting` may have changed, also when another tab does the saving. */
export function watchPinBacklog(onChange: () => void): () => void {
  watchers.add(onChange);
  window.addEventListener('storage', changed);
  changed();
  return () => {
    watchers.delete(onChange);
    if (!watchers.size) window.removeEventListener('storage', changed);
  };
}
