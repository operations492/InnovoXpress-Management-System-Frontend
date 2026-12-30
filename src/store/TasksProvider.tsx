/**
 * The consignment writes, backed by the real API.
 *
 * The public shape is the fixture era's on purpose — every consumer
 * (`useTaskActions`, the modals) kept working without edits — minus bulk update
 * and delete, which only ever had no-op bodies because the backend has neither.
 *
 * The list itself is read by `useTasks`, only while the table is open. This
 * provider is mounted on every page, and each change would cost every open
 * console a read of 500 orders nobody is looking at.
 *
 * Mutations do not hand-roll rollback. Each one invalidates the query on success
 * and lets the cache be the single source of truth; a failed write simply never
 * lands, so there is nothing to undo.
 */
import { createContext, useContext, useMemo } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type { BulkUnassignResultDto, ConsignmentDto } from '@/lib/api';
import type { Task, TaskItem } from '@/domain/types';
import { nameSome } from '@/domain/format';
import type { TaskStatus } from '@/domain/status';
import type { TaskFormValues } from '@/domain/schemas';
import { detailToTask, toConsignmentPayload } from '@/domain/mappers';
import { opsLogKey } from '@/features/opsLog/useOpsLog';
import { assignMany, unassignMany } from './bulkOrders';

export const CONSIGNMENTS_KEY = ['consignments'] as const;
/** Under the orders' key, so every write of this console refreshes them with it. */
export const DASHBOARD_KEY = ['consignments', 'dashboard'] as const;
/** The order lists opened from the dashboard, filtered by the server: [...BOARD_LIST_KEY, filter]. */
export const BOARD_LIST_KEY = ['consignments', 'board'] as const;
export const DRIVERS_KEY = ['drivers'] as const;
export const REFERENCE_KEY = ['reference'] as const;
/** An order's quotes are `[...CONSIGNMENT_QUOTES_KEY, id]`; the server derives `locked` from its status. */
export const CONSIGNMENT_QUOTES_KEY = ['consignment-quotes'] as const;

/**
 * `Error.name` of a bulk assign that left some orders unassigned. Its message is
 * already the whole summary ("2 of 3 assigned. Not assigned: …"), so the toast
 * shows it as-is rather than prefixing "Could not assign".
 */
export const PARTIAL_ASSIGN_ERROR = 'PartialAssignError';

interface TasksStore {
  /** `onError` is optional and additive: existing callers keep their fire-and-forget call. */
  assign: (ids: string[], driverId: string, onError?: (error: unknown) => void) => void;
  unassign: (id: string) => void;
  /** Resolves with the server's per-order result; rejects only if the request itself fails. */
  unassignMany: (ids: string[]) => Promise<BulkUnassignResultDto>;
  changeStatus: (id: string, status: TaskStatus) => Promise<void>;
  create: (values: TaskFormValues, items: TaskItem[]) => Promise<Task>;
  /** `editReason` is required by the server once the order has started, and ignored before. */
  update: (id: string, values: TaskFormValues, items: TaskItem[], editReason?: string) => Promise<Task>;
  assigning: boolean;
}

const TasksContext = createContext<TasksStore | null>(null);

/**
 * A save replaces the whole receiver, and the pin of an imported order is looked up
 * after the order exists: one that landed since the form was filled would be wiped,
 * with its postcode, and nothing looks it up again. So a form without a pin asks first.
 */
async function withFoundPin(id: string, values: TaskFormValues): Promise<TaskFormValues> {
  if (values.destLat !== null) return values;
  const { receiver } = await api.getConsignment(id);
  if (receiver.lat == null || receiver.lng == null) return values;
  // Someone else moved the order meanwhile: their pin is not this address.
  if (receiver.line1.trim() !== values.dest.trim() || receiver.city.trim() !== values.destCity.trim()) return values;
  return {
    ...values,
    destLat: receiver.lat,
    destLng: receiver.lng,
    destProvince: values.destProvince.trim() || (receiver.province ?? ''),
    destPostcode: values.destPostcode.trim() || (receiver.postcode ?? ''),
  };
}

export function TasksProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();

  // Kept warm for the forms' customer list and service levels. The payload no
  // longer needs it: the customer travels as the id the picker chose.
  useQuery({
    queryKey: REFERENCE_KEY,
    queryFn: () => api.reference(),
    staleTime: 5 * 60_000, // clients and drivers barely change
  });

  /**
   * Assigning changes an order AND a driver's load, and it can take the order off a
   * planned route. Editing an address or a deadline changes what a route shows.
   */
  const invalidateAll = () => {
    void qc.invalidateQueries({ queryKey: CONSIGNMENTS_KEY });
    void qc.invalidateQueries({ queryKey: DRIVERS_KEY });
    void qc.invalidateQueries({ queryKey: ['routes'] });
  };

  const assignM = useMutation({
    mutationFn: async ({ ids, driverId }: { ids: string[]; driverId: string }) => {
      const [first] = ids;
      if (ids.length === 1 && first) {
        await api.assignDriver(first, driverId);
        return;
      }
      // The server assigns what it can and names each order it refused, so a
      // partial result is reported, not hidden.
      const { failed, counts } = await assignMany(ids, driverId);
      if (failed.length > 0) {
        const err = new Error(`${counts.assigned} of ${counts.requested} assigned. Not assigned: ${nameSome(failed)}`);
        err.name = PARTIAL_ASSIGN_ERROR;
        throw err;
      }
    },
    // Settled, not success: a partial bulk assign throws yet still moved orders.
    onSettled: invalidateAll,
  });

  const unassignM = useMutation({
    mutationFn: (id: string) => api.unassignDriver(id),
    onSuccess: invalidateAll,
  });

  const unassignManyM = useMutation({
    mutationFn: unassignMany,
    // Settled, because a later request can fail after an earlier one went through.
    onSettled: invalidateAll,
  });

  const statusM = useMutation({
    mutationFn: ({ id, status }: { id: string; status: TaskStatus }) =>
      api.changeStatus(id, status),
    onSuccess: (_dto, { id }) => {
      invalidateAll();
      // Its quotes carry `locked`, worked out from the status: a cached copy would
      // keep the editor open on an order that has started moving.
      void qc.invalidateQueries({ queryKey: [...CONSIGNMENT_QUOTES_KEY, id] });
    },
  });

  const createM = useMutation({
    mutationFn: ({ values, items }: { values: TaskFormValues; items: TaskItem[] }) =>
      api.createConsignment(toConsignmentPayload(values, items)),
    onSuccess: invalidateAll,
  });

  const updateM = useMutation({
    mutationFn: async ({
      id,
      values,
      items,
      editReason,
    }: {
      id: string;
      values: TaskFormValues;
      items: TaskItem[];
      editReason?: string;
    }) =>
      api.updateConsignment(id, {
        ...toConsignmentPayload(await withFoundPin(id, values), items),
        // An emptied External ID has to be said: left out, the server keeps the old
        // one. Null puts our own number back.
        ...(values.externalId?.trim() === '' ? { clientReference: null } : {}),
        ...(editReason ? { editReason } : {}),
      }),
    onSuccess: (dto, { id, editReason }) => {
      // The answer is the whole order. Without it, a card opened again soon would
      // show the values from before, and saving that would write them back. The
      // unread chat count comes with a read only, so it stays as it was.
      qc.setQueryData<ConsignmentDto>(['consignment', id], (old) => ({ chatUnread: old?.chatUnread, ...dto }));
      invalidateAll();
      // The server writes the reason and what changed into the order's Ops Log.
      if (editReason) void qc.invalidateQueries({ queryKey: opsLogKey(id) });
    },
  });

  const value = useMemo<TasksStore>(
    () => ({
      assigning: assignM.isPending || unassignM.isPending || unassignManyM.isPending,

      // One id keeps the single-order endpoint; a selection goes through
      // assign-bulk, and any order it refused rejects with a summary naming it.
      assign: (ids, driverId, onError) => {
        if (ids.length === 0) return;
        assignM.mutate({ ids, driverId }, { onError: (e) => onError?.(e) });
      },
      unassign: (id) => unassignM.mutate(id),
      unassignMany: (ids) => unassignManyM.mutateAsync(ids),
      changeStatus: async (id, status) => {
        await statusM.mutateAsync({ id, status });
      },

      create: async (values, items) => {
        const dto = await createM.mutateAsync({ values, items });
        return detailToTask(dto);
      },
      update: async (id, values, items, editReason) => {
        const dto = await updateM.mutateAsync({ id, values, items, editReason });
        return detailToTask(dto);
      },

      // There is no remove: deleting a consignment is not an API the backend
      // exposes — orders are operational history, not rows to remove.
    }),
    [assignM, unassignM, unassignManyM, statusM, createM, updateM],
  );

  return <TasksContext.Provider value={value}>{children}</TasksContext.Provider>;
}

export function useTasksStore(): TasksStore {
  const ctx = useContext(TasksContext);
  if (!ctx) throw new Error('useTasksStore must be used within <TasksProvider>');
  return ctx;
}

/** Active customers (from /api/reference), for the customer picker's first list. */
export function useClients() {
  const { data } = useQuery({
    queryKey: REFERENCE_KEY,
    queryFn: () => api.reference(),
    staleTime: 5 * 60_000,
  });
  return data?.clients ?? [];
}

/** Active service levels in dropdown order, for the consignment form. */
export function useServiceLevels() {
  const { data } = useQuery({
    queryKey: REFERENCE_KEY,
    queryFn: () => api.reference(),
    staleTime: 5 * 60_000,
  });
  return data?.serviceLevels ?? [];
}
