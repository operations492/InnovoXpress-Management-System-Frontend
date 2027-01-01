import type { ShiftDto } from '@/lib/api';
import { businessClock } from '@/domain/businessTime';
import { clockUnlessDay, SHIFT_STATUS, shiftDay } from '@/domain/shifts';
import { cn } from '@/lib/utils';

/** "Dynacare shift" beside a driver who has one open. Not their sign-in ("On shift"), and it blocks nothing. */
export function DriverShiftTag({ shift: s }: { shift: ShiftDto }) {
  const running = s.status === 'RUNNING';
  // It can be agreed for a day that is still far away.
  const agreed = s.plannedStartAt
    ? `. Agreed start: ${shiftDay(s.plannedStartAt)}, ${businessClock(s.plannedStartAt)}`
    : '';
  return (
    <span
      title={
        s.startedAt
          ? `Started at ${clockUnlessDay(s.startedAt, new Date().toISOString())}`
          : `${SHIFT_STATUS[s.status].label}${agreed}`
      }
      className={cn(
        'inline-block h-[18px] max-w-full self-start truncate rounded-[4px] px-1.5 text-[11px] leading-[18px] font-semibold',
        running
          ? 'bg-[color-mix(in_srgb,var(--status-success)_12%,var(--bg-panel))] text-[color-mix(in_srgb,var(--status-success)_72%,var(--color-foreground))]'
          : 'bg-background text-body',
      )}
    >
      {s.client.name} shift{running ? '' : ', not started'}
    </span>
  );
}
