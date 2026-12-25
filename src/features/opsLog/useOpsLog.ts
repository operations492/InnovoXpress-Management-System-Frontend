/**
 * Server state for one order's Ops Log — the internal, append-only notes.
 *
 * One query per order, always `filter=all`: the filter chips are applied
 * client-side, so switching chips costs no round trip and the tab count, the
 * banner and the thread all read the same answer. Realtime (`dispatch:tasks`)
 * invalidates `opsLogKey(id)` on a change; the 60 s poll is the safety net,
 * because broadcast is best-effort.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type CreateOpsNoteInput } from '@/lib/api';
import { refreshOrders } from '@/store/refreshOrders';

export const opsLogKey = (id: string) => ['consignment-notes', id] as const;

export function useOpsLog(id: string | null | undefined) {
  return useQuery({
    queryKey: opsLogKey(id ?? ''),
    queryFn: () => api.listOpsNotes(id as string, 'all'),
    enabled: !!id,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
  });
}

/** `text` is the resolution (resolve) or the reason (withdraw, retract). */
interface CloseOutVars {
  noteId: string;
  text: string;
}

export function useOpsLogActions(id: string) {
  const qc = useQueryClient();

  // A note changes the grid row's digest (count, badges, the Ops filter), so the
  // consignment lists refresh too. The log itself is awaited, so `mutateAsync`
  // resolves once the thread already shows the change.
  const settle = () => {
    void qc.invalidateQueries({ queryKey: ['consignments'] });
    return qc.invalidateQueries({ queryKey: opsLogKey(id) });
  };

  // Recording a cancellation sets the order to Cancelled, and taking it back
  // reopens the order, so its driver, its route and its proofs change with it.
  const settleMove = () => {
    refreshOrders(qc);
    // Waits for the refetch just started instead of starting a second one.
    return qc.invalidateQueries({ queryKey: opsLogKey(id) }, { cancelRefetch: false });
  };

  const add = useMutation({
    mutationFn: (input: CreateOpsNoteInput) => api.addOpsNote(id, input),
    onSettled: (_note, _error, input) => (input.kind === 'CANCELLATION' ? settleMove() : settle()),
  });

  const resolve = useMutation({
    mutationFn: ({ noteId, text }: CloseOutVars) => api.resolveOpsNote(id, noteId, text),
    onSettled: settle,
  });

  /** "Reinstate" in the UI: withdraws a standing cancellation. */
  const withdraw = useMutation({
    mutationFn: ({ noteId, text }: CloseOutVars) => api.withdrawOpsNote(id, noteId, text),
    onSettled: settleMove,
  });

  const retract = useMutation({
    mutationFn: ({ noteId, text }: CloseOutVars) => api.retractOpsNote(id, noteId, text),
    onSettled: settleMove,
  });

  return { add, resolve, withdraw, retract };
}
