import { createContext, useContext } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { DashboardDto } from '@/lib/api';
import { saveDashboard, savedDashboard } from '@/lib/dashboardCache';
import { businessTodayISO } from '@/domain/businessTime';
import { DASHBOARD_KEY } from '@/store/TasksProvider';
import { useAuth } from '@/state/AuthProvider';

/**
 * One request feeds every card, so all of them show the same moment and never
 * contradict each other.
 */
const dashboardOptions = (userId: string) =>
  queryOptions({
    queryKey: DASHBOARD_KEY,
    queryFn: async ({ signal }) => {
      const data = await api.dashboard();
      // Signing out cancels the request: a late answer must not bring back what was just cleared.
      if (!signal.aborted) saveDashboard(userId, data);
      return data;
    },
    initialData: () => savedDashboard(userId, businessTodayISO())?.data,
    initialDataUpdatedAt: () => savedDashboard(userId, businessTodayISO())?.at,
  });

/**
 * The page's own subscription: the only one that asks. Live changes arrive
 * through DispatchRealtimeProvider; the poll is the net underneath (broadcast is
 * best-effort) and brings what no signal announces: new positions, and midnight.
 */
export function useDashboardFeed() {
  const { user } = useAuth();
  return useQuery({
    ...dashboardOptions(user.id),
    // Whatever was kept is only there to look at until the answer comes.
    refetchOnMount: 'always',
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

/** Set around the cards in the Add window, which shows them with made-up orders. */
export const SampleContext = createContext<DashboardDto | null>(null);
export const useSample = () => useContext(SampleContext);

export interface CardData<T> {
  /** Undefined until the first answer. */
  data: T | undefined;
  /** The first answer never came. A failed refresh keeps the numbers and is reported by the page. */
  failed: boolean;
}

/**
 * One card's part of the answer. TanStack keeps the previous object when nothing
 * in it changed, so a card redraws only when its own numbers do.
 */
export function useCard<T>(select: (d: DashboardDto) => T): CardData<T> {
  const sample = useSample();
  const { user } = useAuth();
  const { data, isLoadingError } = useQuery({
    ...dashboardOptions(user.id),
    select,
    enabled: !sample,
    // The page asks; a card that mounts later (Add, scrolling) only reads.
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return sample ? { data: select(sample), failed: false } : { data, failed: isLoadingError };
}
