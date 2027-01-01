import type { CSSProperties } from 'react';
import type { ShiftStatusDto } from '@/lib/api';
import { SHIFT_STATUS } from '@/domain/shifts';

/** Gives a row or a pill the colour of its status. */
export const statusStyle = (status: ShiftStatusDto) =>
  ({ '--row-status': `var(--status-${SHIFT_STATUS[status].tone})` }) as CSSProperties;

/** One line of a small menu. */
export const MENU_ITEM =
  'flex w-full items-center gap-2 px-3 py-2 text-left text-[13px] text-foreground transition-colors hover:bg-accent';

export const callHref = (mobile: string) => `tel:${mobile.replace(/[^\d+]/g, '')}`;
