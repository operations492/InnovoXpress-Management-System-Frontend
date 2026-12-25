import { api } from '@/lib/api';
import type { BulkAssignResultDto, BulkUnassignResultDto } from '@/lib/api';
import { requestProblem } from '@/features/tasks/hooks/useOverrideStatus';
import { chunk } from '@/features/tasks/import/reviewModel';

/*
 * Assign and unassign for a selection of any size, for the consignments table and
 * the dispatch map alike. After a failure read the orders again too: an earlier
 * request may have gone through.
 */

/** Orders per assign or unassign request (the server's MAX_BULK_ASSIGN). */
const MAX_PER_REQUEST = 500;

/**
 * Sends a selection in as many requests as it takes. When a later one fails, the
 * message says how far it got, because the orders before it did change.
 */
async function inRequests<R>(ids: string[], send: (part: string[]) => Promise<R>): Promise<R[]> {
  const answers: R[] = [];
  for (const part of chunk(ids, MAX_PER_REQUEST)) {
    try {
      answers.push(await send(part));
    } catch (err) {
      if (answers.length === 0) throw err;
      const sent = answers.length * MAX_PER_REQUEST;
      throw new Error(`only the first ${sent} of ${ids.length} orders were sent. ${requestProblem(err)}`);
    }
  }
  return answers;
}

export async function assignMany(ids: string[], driverId: string): Promise<BulkAssignResultDto> {
  const answers = await inRequests(ids, (part) => api.assignBulk(part, driverId));
  const assigned = answers.flatMap((res) => res.assigned);
  const failed = answers.flatMap((res) => res.failed);
  return {
    driverId,
    assigned,
    failed,
    counts: { requested: ids.length, assigned: assigned.length, failed: failed.length },
  };
}

export async function unassignMany(ids: string[]): Promise<BulkUnassignResultDto> {
  const answers = await inRequests(ids, api.unassignBulk);
  const unassigned = answers.flatMap((res) => res.unassigned);
  const failed = answers.flatMap((res) => res.failed);
  return {
    unassigned,
    failed,
    counts: { requested: ids.length, unassigned: unassigned.length, failed: failed.length },
  };
}
