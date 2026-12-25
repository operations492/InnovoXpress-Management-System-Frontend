import type { InvoiceLineDto } from '@/lib/api';

/**
 * Dispatch moved the order off Delivered after it was invoiced. The invoice
 * keeps what it charged, and the server refuses to price the job again
 * (409 JOB_NOT_DELIVERED). The same test it uses, so a missing status passes.
 */
export function movedOffDelivered(line: Pick<InvoiceLineDto, 'consignment'>): boolean {
  const { status } = line.consignment;
  return Boolean(status) && status !== 'DELIVERED';
}
