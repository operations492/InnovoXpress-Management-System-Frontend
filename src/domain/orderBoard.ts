/**
 * The groups of orders the dashboard counts, and the link that opens one of them
 * in Consignments.
 *
 * What a group means is decided by the server (`utils/orderBoard.ts` there), for
 * the count and for the list alike, so the two cannot disagree. This file only
 * carries its name through the URL. No React here.
 */
import { TASK_STATUSES } from './status';
import type { TaskStatus, TaskTab } from './status';

export const ORDER_BOARDS = [
  'active',
  'overdue',
  'due-today',
  'not-due',
  'delivered-today',
  'unassigned',
  'unassigned-due',
  'failed',
] as const;
export type OrderBoard = (typeof ORDER_BOARDS)[number];

const BOARD: Record<OrderBoard, { label: string; tab: TaskTab }> = {
  active: { label: 'Active', tab: 'active' },
  overdue: { label: 'Overdue', tab: 'active' },
  'due-today': { label: 'Due today', tab: 'active' },
  'not-due': { label: 'Not due yet', tab: 'active' },
  'delivered-today': { label: 'Delivered today', tab: 'completed' },
  unassigned: { label: 'Unassigned', tab: 'active' },
  'unassigned-due': { label: 'Due today, unassigned', tab: 'active' },
  failed: { label: 'Failed', tab: 'failed' },
};

export interface BoardFilter {
  board: OrderBoard;
  clientId?: string;
  driverId?: string;
  status?: TaskStatus;
  /** Whose orders, in words, for the chip: a customer's, driver's or status's name. */
  who?: string;
}

/** The URL parameters that make up a board filter. Always set and cleared together. */
export const BOARD_PARAMS = ['board', 'client', 'driverId', 'st', 'who'] as const;

/** `tab` only for a link that needs another tab than its board's own, such as New. */
export function boardLink(f: BoardFilter, tab: TaskTab = BOARD[f.board].tab): string {
  const p = new URLSearchParams();
  if (tab !== 'active') p.set('tab', tab);
  p.set('board', f.board);
  if (f.clientId) p.set('client', f.clientId);
  if (f.driverId) p.set('driverId', f.driverId);
  if (f.status) p.set('st', f.status);
  if (f.who) p.set('who', f.who);
  return `/tasks?${p.toString()}`;
}

/** Null when the page was not opened from the dashboard: the ordinary list. */
export function readBoard(p: URLSearchParams): BoardFilter | null {
  const board = p.get('board') as OrderBoard | null;
  if (!board || !ORDER_BOARDS.includes(board)) return null;
  const st = p.get('st') as TaskStatus | null;
  return {
    board,
    clientId: p.get('client') || undefined,
    driverId: p.get('driverId') || undefined,
    status: st && TASK_STATUSES.includes(st) ? st : undefined,
    who: p.get('who') || undefined,
  };
}

/** "Daraz · Due today" */
export function boardLabel(f: BoardFilter): string {
  return f.who ? `${f.who} · ${BOARD[f.board].label}` : BOARD[f.board].label;
}
