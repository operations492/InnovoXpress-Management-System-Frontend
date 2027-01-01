import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ShiftDto, ShiftUpdateDto } from '@/lib/api';
import type { IconName } from '@/ui';
import { playAlertTone } from './alertTone';

/* Which customer shifts pop up. The cards are ShiftCards.tsx; where they go and how many
   fit is AlertsProvider, together with the alerts. */

/** A card that stays until the shift no longer needs somebody. */
export interface ShiftNeed {
  /** Another one when a problem grows, so a card that was closed comes back then. */
  key: string;
  shift: ShiftDto;
  /** Null: the shift waits for approval. */
  issue: ShiftDto['issue'];
}

/**
 * Requests first, the longest waiting on top, as the server lists them. Of the problems the
 * newest: old ones that nobody settles must not keep the one that just made a sound away.
 */
const needsOf = (shifts: ShiftDto[]): ShiftNeed[] => [
  ...shifts
    .filter((s) => s.status === 'WAITING')
    .map((shift) => ({ key: `approval:${shift.id}`, shift, issue: null })),
  ...shifts
    .flatMap((shift) =>
      shift.issue ? [{ key: `issue:${shift.id}:${shift.issue.at}`, shift, issue: shift.issue }] : [],
    )
    .sort((a, b) => Date.parse(b.issue.at) - Date.parse(a.issue.at)),
];

const HIDDEN_KEY = 'innovo.shifts.hidden';

function readHidden(): string[] {
  try {
    return JSON.parse(window.localStorage.getItem(HIDDEN_KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
}

/** The shifts a card stays for, without the cards that were closed on this computer. */
export function useShiftNeeds(shifts: ShiftDto[] | undefined) {
  const all = useMemo(() => needsOf(shifts ?? []), [shifts]);

  // One sound for each new one. What was there at sign-in or reload is shown without it.
  const heard = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!shifts) return;
    const before = heard.current;
    heard.current = new Set(all.map((n) => n.key));
    if (before && all.some((n) => !before.has(n.key))) playAlertTone();
  }, [shifts, all]);

  const [hidden, setHidden] = useState(readHidden);
  useEffect(() => {
    const closedInAnotherTab = (e: StorageEvent) => {
      if (e.key === HIDDEN_KEY) setHidden(readHidden());
    };
    window.addEventListener('storage', closedInAnotherTab);
    return () => window.removeEventListener('storage', closedInAnotherTab);
  }, []);
  const hide = useCallback(
    (key: string) => {
      const next = [...hidden.filter((k) => all.some((n) => n.key === k)), key];
      setHidden(next);
      try {
        window.localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      } catch {
        // The browser would not store it: hidden until the next reload, then.
      }
    },
    [hidden, all],
  );

  const needs = useMemo(() => all.filter((n) => !hidden.includes(n.key)), [all, hidden]);
  return { needs, hide };
}

/** What a driver did that fades by itself. A request or a problem has a card that stays. */
export const SHIFT_NEWS: Partial<Record<ShiftUpdateDto['kind'], { icon: IconName; did: string }>> = {
  ACCEPTED: { icon: 'check', did: 'accepted' },
  DECLINED: { icon: 'ban', did: 'declined' },
  WITHDRAWN: { icon: 'ban', did: 'withdrew from' },
  STARTED: { icon: 'clock', did: 'started' },
  ENDED: { icon: 'check', did: 'ended' },
};
