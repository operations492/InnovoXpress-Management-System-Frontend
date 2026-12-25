import type { Task } from '@/domain/types';

/**
 * The amber tag on a Delivered order that has no current delivery proof, because
 * dispatch set the status. Renders nothing for anything else, and nothing when
 * the server did not say which stops have a proof.
 */
export function NoProofChip({ task }: { task: Pick<Task, 'status' | 'proofLegs'> }) {
  if (task.status !== 'DELIVERED' || !task.proofLegs || task.proofLegs.includes('DELIVERY')) return null;
  return (
    <span
      title="Marked delivered by dispatch, without a delivery proof"
      className="shrink-0 whitespace-nowrap rounded bg-warning px-1.5 py-0.5 text-[9.5px] font-bold uppercase leading-none tracking-wide text-white"
    >
      No proof
    </span>
  );
}
