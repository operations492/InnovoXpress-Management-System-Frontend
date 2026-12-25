import type { ReactNode } from 'react';
import { secondNumber, type OrderNumbers } from '@/domain/format';

/** The title of a window about one order, with our own number small beside it when the title names another. */
export function OrderTitle({ order, children }: { order: OrderNumbers; children: ReactNode }) {
  const ours = secondNumber(order);
  return (
    <span className="inline-flex min-w-0 flex-wrap items-baseline gap-x-2 [overflow-wrap:anywhere]">
      {children}
      {ours && <span className="text-xs font-normal text-muted-foreground">{ours}</span>}
    </span>
  );
}
