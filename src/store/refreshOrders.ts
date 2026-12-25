import type { QueryClient } from '@tanstack/react-query';

/** Everything on screen that shows an order's status, driver, proofs, notes or price. */
const ORDER_KEYS = [
  'consignments',
  'consignment',
  'pod',
  'consignment-notes',
  'consignment-quotes',
  'routes',
  'drivers',
  'invoice',
] as const;

/**
 * Reads the orders again after a status was set by hand. One list, because that
 * happens in three places: Change status, Reinstate & assign, and a cancellation
 * in the Ops Log. Call it after a failure too, as part of the change may have landed.
 */
export function refreshOrders(qc: QueryClient): void {
  for (const key of ORDER_KEYS) void qc.invalidateQueries({ queryKey: [key] });
}
