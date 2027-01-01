import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { SHIFTS_KEY } from '@/features/shifts/live';

/**
 * The ended shifts of a customer that no invoice has yet, and the customer's hourly rate.
 * Kept under SHIFTS_KEY, so a shift that ends, changes or is billed anywhere refreshes it.
 */
export function useShiftCandidates(
  clientId: string,
  days: { from?: string; to?: string },
  enabled: boolean,
) {
  return useQuery({
    queryKey: [...SHIFTS_KEY, 'candidates', clientId, days.from ?? '', days.to ?? ''],
    queryFn: () => api.shiftCandidates({ clientId, from: days.from, to: days.to }),
    enabled,
    refetchOnMount: 'always',
  });
}
