import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api';
import type { OverrideResultDto, OverrideStatusInput } from '@/lib/api';
import { needsDriver } from '@/domain/status';
import type { Task } from '@/domain/types';
import { refreshOrders } from '@/store/refreshOrders';

/** Small enough that the progress line keeps moving. */
const GROUP_SIZE = 50;
/** The server's own limit for one request (MAX_BULK_ASSIGN). */
const MAX_PER_REQUEST = 200;

export type OverrideProgress = (done: number, total: number) => void;

/**
 * The orders of one run, split into requests.
 *
 * The server sends one push per driver per request, so a driver's orders travel
 * together: twelve orders must read as "12 jobs updated", not as several
 * messages. Orders nobody is told about can be split anywhere.
 */
export function groupOrders(input: OverrideStatusInput, tasks: Task[]): string[][] {
  const driverOf = new Map(tasks.map((t) => [t.id, t.driverId]));
  const newDriver = needsDriver(input.status) ? (input.driverId ?? '') : '';
  // One driver taking every order is told about all of them, so they all belong
  // together as far as the server's limit allows.
  const size = newDriver && input.driverForAll ? MAX_PER_REQUEST : GROUP_SIZE;

  const byDriver = new Map<string, string[]>();
  for (const id of new Set(input.consignmentIds)) {
    const driver = driverOf.get(id) || newDriver;
    byDriver.set(driver, [...(byDriver.get(driver) ?? []), id]);
  }

  const groups: string[][] = [];
  for (const [driver, ids] of byDriver) {
    const step = driver ? MAX_PER_REQUEST : GROUP_SIZE;
    for (let i = 0; i < ids.length; i += step) {
      const part = ids.slice(i, i + step);
      const withRoom = groups.find((g) => g.length + part.length <= size);
      if (withRoom) withRoom.push(...part);
      else groups.push(part);
    }
  }
  return groups;
}

/** What to tell the operator when a whole request failed, not one order in it. */
export function requestProblem(err: unknown): string {
  // fetch rejects with a bare "Failed to fetch". The server may have done the
  // work before the line dropped, and asking again is safe: it skips those.
  if (err instanceof TypeError) return 'No answer from the server. Check the connection and try again.';
  return err instanceof Error && err.message ? err.message : 'Could not change the status. Try again.';
}

/**
 * Sets a status by hand on one order or many, and answers with one merged result.
 *
 * An order the server refuses is in `failed`, and so is every order of a request
 * that failed after an earlier one went through. It rejects only when the first
 * request fails, because then nothing is known to have changed.
 */
export function useOverrideStatus(): (
  input: OverrideStatusInput,
  tasks: Task[],
  onProgress?: OverrideProgress,
) => Promise<OverrideResultDto> {
  const qc = useQueryClient();

  return useCallback(
    async (input, tasks, onProgress) => {
      const groups = groupOrders(input, tasks);
      const total = groups.reduce((sum, g) => sum + g.length, 0);
      const updated: string[] = [];
      const skipped: string[] = [];
      const failed: OverrideResultDto['failed'] = [];

      let done = 0;
      onProgress?.(done, total);
      try {
        for (const ids of groups) {
          try {
            const res = await api.overrideStatus({ ...input, consignmentIds: ids });
            updated.push(...res.updated);
            skipped.push(...res.skipped);
            failed.push(...res.failed);
          } catch (err) {
            if (done === 0) throw err;
            const code = err instanceof ApiError ? err.code : 'NO_ANSWER';
            const message = requestProblem(err);
            for (const id of ids) {
              failed.push({ id, orderNo: tasks.find((t) => t.id === id)?.orderNo ?? null, code, message });
            }
          }
          done += ids.length;
          onProgress?.(done, total);
        }
      } finally {
        // Also after a failure: an earlier group, or the one whose answer was
        // lost, may have changed orders.
        refreshOrders(qc);
      }

      return {
        status: input.status,
        updated,
        skipped,
        failed,
        counts: {
          requested: total,
          updated: updated.length,
          skipped: skipped.length,
          failed: failed.length,
        },
      };
    },
    [qc],
  );
}
