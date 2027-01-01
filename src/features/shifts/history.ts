import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { api, type ShiftHistoryParams } from '@/lib/api';

/**
 * Customers a shift can be for. Apart from the shifts: it does not change along with them.
 * Read again whenever it is shown: an admin may come straight from switching one on.
 */
export const useShiftCustomers = () =>
  useQuery({
    queryKey: ['shift-customers'],
    queryFn: api.shiftCustomers,
    staleTime: 0,
  });

export type HistoryFilter = Pick<ShiftHistoryParams, 'billed' | 'clientId' | 'from' | 'to' | 'q'>;

/** Shifts that are over, newest first, 50 at a time. `state` null: none are wanted. */
export function useShiftHistory(state: 'ended' | 'closed' | null, filter: HistoryFilter) {
  return useInfiniteQuery({
    queryKey: ['shifts', 'history', state, filter],
    queryFn: ({ pageParam }) =>
      api.shiftHistory({ state: state!, ...filter, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: '',
    getNextPageParam: (page) => page.nextCursor,
    enabled: state !== null,
    staleTime: 10_000,
    // While a filter changes the old rows stay, but never those of the other tab.
    placeholderData: (rows, query) => (query?.queryKey[2] === state ? rows : undefined),
  });
}
