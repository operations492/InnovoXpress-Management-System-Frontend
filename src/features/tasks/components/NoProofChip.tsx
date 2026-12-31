import type { Task } from '@/domain/types';

/**
 * Delivered, but without a current delivery proof, because dispatch set the status.
 * Not said when the server did not tell which stops have a proof.
 */
export function lacksProof(task: Pick<Task, 'status' | 'proofLegs'>): boolean {
  return task.status === 'DELIVERED' && !!task.proofLegs && !task.proofLegs.includes('DELIVERY');
}

/** The amber tag that says so. The table has a small camera instead. */
export function NoProofChip({ task }: { task: Pick<Task, 'status' | 'proofLegs'> }) {
  if (!lacksProof(task)) return null;
  return (
    <span
      title="Marked delivered by dispatch, without a delivery proof"
      className="shrink-0 whitespace-nowrap rounded bg-warning px-1.5 py-0.5 text-[9.5px] font-bold uppercase leading-none tracking-wide text-on-accent"
    >
      No proof
    </span>
  );
}
