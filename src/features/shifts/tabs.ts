import type { ShiftDto, ShiftStatusDto } from '@/lib/api';

/* The four tabs, and which shifts are in them. */

export type ShiftTab = 'waiting' | 'running' | 'ended' | 'closed';

export const tabOf = (status: ShiftStatusDto): ShiftTab => {
  switch (status) {
    case 'ASKED':
    case 'WAITING':
    case 'READY':
      return 'waiting';
    case 'RUNNING':
      return 'running';
    case 'ENDED':
      return 'ended';
    default:
      return 'closed';
  }
};

/** What waits for an operator first, then by the time the shift is for. */
export const sortWaiting = (shifts: ShiftDto[]): ShiftDto[] => {
  const rank = (s: ShiftDto) => (s.status === 'WAITING' ? 0 : 1);
  const at = (s: ShiftDto) => Date.parse(s.plannedStartAt ?? s.requestedAt);
  return [...shifts].sort((a, b) => rank(a) - rank(b) || at(a) - at(b));
};

/** The longest running first. */
export const sortRunning = (shifts: ShiftDto[]): ShiftDto[] =>
  [...shifts].sort((a, b) => Date.parse(a.startedAt!) - Date.parse(b.startedAt!));

/** By the name of the driver or the customer, as the server searches the past ones. */
export function searchShifts(shifts: ShiftDto[], text: string): ShiftDto[] {
  const needle = text.trim().toLowerCase();
  return shifts.filter((s) =>
    [s.driver.name, s.client.name].some((name) => name.toLowerCase().includes(needle)),
  );
}
