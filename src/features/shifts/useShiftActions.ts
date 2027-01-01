import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '@/components/Toast';
import type { ShiftAnswer } from '@/lib/api';
import { SHIFTS_KEY } from './live';

/**
 * Runs one action on a shift: says what happened, in the server's own words when it was
 * refused ("Sara approved it at 9:02:13 AM"), and reads the shifts again either way,
 * because a refusal means that the screen was old.
 */
export function useShiftActions() {
  const qc = useQueryClient();
  const { flash } = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);

  /** Null when it worked, else why not. For a window, where the reason can stay on screen. */
  const attempt = useCallback(
    async (key: string, act: () => Promise<ShiftAnswer>, said: string): Promise<string | null> => {
      setBusyId(key);
      try {
        const { outcome } = await act();
        flash(outcome === 'alreadyDone' ? 'That was already done' : said);
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : 'That did not work. Try again.';
      } finally {
        setBusyId(null);
        void qc.invalidateQueries({ queryKey: SHIFTS_KEY });
      }
    },
    [qc, flash],
  );

  const run = useCallback(
    async (key: string, act: () => Promise<ShiftAnswer>, said: string): Promise<boolean> => {
      const refused = await attempt(key, act, said);
      if (refused !== null) flash(refused);
      return refused === null;
    },
    [attempt, flash],
  );

  /** `busyId` is the key of the action under way: a shift's id, or 'new'. */
  return { run, attempt, busyId };
}
