/**
 * Store actions wrapped with toast feedback — the single place components call
 * to mutate.
 *
 * Toasts now fire AFTER the server answers. Previously every action flashed
 * "Task saved" unconditionally before anything was persisted, so a failed
 * request still looked like a success.
 */
import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PARTIAL_ASSIGN_ERROR, useTasksStore } from '@/store/TasksProvider';
import { useToast } from '@/components/Toast';
import { ApiError } from '@/lib/api';
import type { BulkUnassignResultDto } from '@/lib/api';
import { mainNumber } from '@/domain/format';
import { MappingError } from '@/domain/mappers';
import { CANCELLATION_ON_FILE, useReinstateAssign } from '@/features/opsLog/ReinstateAssignProvider';
import type { TaskFormValues } from '@/domain/schemas';
import type { Task, TaskItem } from '@/domain/types';

function reason(e: unknown): string {
  if (e instanceof ApiError) {
    // "Validation failed" on its own tells the operator nothing. The server
    // sends per-field errors in `details` — surface them or the message is
    // impossible to act on.
    const fields = e.details as Record<string, string[]> | undefined;
    if (fields && typeof fields === 'object') {
      const parts = Object.entries(fields)
        .map(([field, msgs]) => `${field}: ${Array.isArray(msgs) ? msgs.join(', ') : msgs}`)
        .filter(Boolean);
      if (parts.length) return `${e.message} — ${parts.join('; ')}`;
    }
    return e.message;
  }
  if (e instanceof MappingError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong';
}

export function useTaskActions() {
  const store = useTasksStore();
  const { flash } = useToast();
  const qc = useQueryClient();
  const { prompt: promptReinstate } = useReinstateAssign();

  return useMemo(
    () => ({
      assign: (ids: string[], driverId: string) => {
        store.assign(ids, driverId, (e) => {
          // One order refused because the customer cancelled it: offer to
          // reinstate and retry in place of a dead-end toast. Bulk refusals
          // keep the summary — each failed[] row already names its reason.
          const [only] = ids;
          if (ids.length === 1 && only && e instanceof ApiError && e.code === CANCELLATION_ON_FILE) {
            promptReinstate({ consignmentId: only, driverId, message: e.message });
            return;
          }
          // A partial bulk assign's message is already the summary; anything else
          // is a refusal of the whole request.
          flash(
            e instanceof Error && e.name === PARTIAL_ASSIGN_ERROR
              ? e.message
              : `Could not assign: ${reason(e)}`,
          );
        });
      },
      unassign: (id: string) => store.unassign(id),
      /** Resolves with the per-order result for the caller to summarise; rejects if the request fails. */
      unassignMany: (ids: string[]): Promise<BulkUnassignResultDto> => store.unassignMany(ids),
      create: async (values: TaskFormValues, items: TaskItem[]): Promise<Task | null> => {
        try {
          const task = await store.create(values, items);
          flash(`Consignment ${mainNumber(task)} created`);
          return task;
        } catch (e) {
          flash(`Could not create: ${reason(e)}`);
          return null;
        }
      },
      /** Resolves true once saved, false when the save failed (both after their flash). */
      update: async (
        id: string,
        values: TaskFormValues,
        items: TaskItem[],
        editReason?: string,
      ): Promise<boolean> => {
        try {
          await store.update(id, values, items, editReason);
        } catch (e) {
          flash(`Could not save: ${reason(e)}`);
          return false;
        }
        flash('Consignment saved');
        /*
         * The order's quotes carry `changedSinceQuote`, worked out by the server
         * against the live order — so an edit makes any cached copy wrong. Awaited
         * so an open Edit window's refetch lands before the caller saves a quote
         * version and writes that answer into the same key; a closed one is only
         * marked stale and refetches when View or Edit next mounts it.
         */
        await qc.invalidateQueries({ queryKey: ['consignment-quotes', id] });
        return true;
      },
    }),
    [store, flash, qc, promptReinstate],
  );
}
