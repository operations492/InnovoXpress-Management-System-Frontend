import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type ShiftDto, type ShiftsLiveDto } from '@/lib/api';
import { isOpenShift } from '@/domain/shifts';
import { useAuth } from '@/state/AuthProvider';

/* The open customer shifts. One query for the whole console: the page, the pop-ups, the
   number in the menu and the marks on other pages all read this same answer. A change is
   announced on the operators' realtime topic (AlertsProvider) and read again once; the
   poll is the safety net underneath. */

/** Everything about customer shifts. Invalidating it refreshes the lists and the details. */
export const SHIFTS_KEY = ['shifts'] as const;
export const SHIFTS_LIVE_KEY = ['shifts', 'live'] as const;
export const shiftDetailKey = (id: string) => ['shifts', 'detail', id] as const;

export const SHIFTS_POLL_MS = 60_000;

export interface ShiftsLive extends ShiftsLiveDto {
  /** Add it to Date.now() for the server's time: this computer's clock may be wrong. */
  clockOffsetMs: number;
}

async function readLive(): Promise<ShiftsLive> {
  const live = await api.shiftsLive();
  return { ...live, clockOffsetMs: Date.parse(live.now) - Date.now() };
}

export function useShiftsLive() {
  const { user } = useAuth();
  return useQuery({
    queryKey: SHIFTS_LIVE_KEY,
    queryFn: readLive,
    enabled: user.role === 'operator' || user.role === 'admin',
    refetchInterval: SHIFTS_POLL_MS,
    staleTime: 10_000,
    retry: false,
  });
}

/** One timer for all clocks of the same pace, so that they change together, in one go. */
const clocks = new Map<number, { timer: number; readers: Set<(now: number) => void> }>();

function onTick(everyMs: number, read: (now: number) => void): () => void {
  let clock = clocks.get(everyMs);
  if (!clock) {
    const readers: Set<(now: number) => void> = new Set();
    const timer = window.setInterval(() => {
      const now = Date.now();
      readers.forEach((tell) => tell(now));
    }, everyMs);
    clock = { timer, readers };
    clocks.set(everyMs, clock);
  }
  const { timer, readers } = clock;
  readers.add(read);
  return () => {
    readers.delete(read);
    if (readers.size > 0) return;
    window.clearInterval(timer);
    clocks.delete(everyMs);
  };
}

/** The server's time now, ticking. Use it in the smallest part that shows a running time. */
export function useServerNow(clockOffsetMs = 0, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => onTick(everyMs, setNow), [everyMs]);
  return now + clockOffsetMs;
}

/** The open shift of each driver who has one, for the marks on other pages. */
export function useOpenShiftOf(): ReadonlyMap<string, ShiftDto> {
  const shifts = useShiftsLive().data?.shifts;
  return useMemo(
    () => new Map((shifts ?? []).filter((s) => isOpenShift(s.status)).map((s) => [s.driver.id, s])),
    [shifts],
  );
}
