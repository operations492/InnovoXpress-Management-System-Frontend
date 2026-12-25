/**
 * Runs `job` one at a time. Asked for again while it runs, it runs exactly once
 * more afterwards, however often it was asked: a change that lands during a
 * refresh may have missed that refresh's read, so it must not be dropped, and
 * restarting the read instead would never finish while changes keep coming.
 *
 * A run older than `giveUpMs` no longer holds the next one back: a request that
 * hangs after a laptop slept would otherwise stop every later refresh.
 */
export function singleFlight(job: () => Promise<unknown>, giveUpMs = 30_000): () => void {
  let startedAt: number | null = null;
  let again = false;
  let run = 0;

  const start = () => {
    const mine = ++run;
    startedAt = Date.now();
    again = false;
    const done = () => {
      clearTimeout(timer);
      if (mine !== run) return; // Given up on: a later run has taken over.
      startedAt = null;
      if (again) start();
    };
    const timer = setTimeout(done, giveUpMs);
    job().then(done, done);
  };

  return () => {
    // By the clock too: timers stand still while the computer sleeps.
    if (startedAt !== null && Date.now() - startedAt < giveUpMs) again = true;
    else start();
  };
}
