/* Small pieces that the table, the cards and the details of a shift share. */
import { TriangleAlertIcon } from 'lucide-react';
import { Avatar, Icon } from '@/ui';
import { cn } from '@/lib/utils';
import type { ShiftDto, ShiftStatusDto } from '@/lib/api';
import { hms, SHIFT_STATUS, shiftSeconds, shiftWarnings } from '@/domain/shifts';
import { useDriversStore } from '@/store/DriversProvider';
import { useServerNow } from '../live';
import { statusStyle } from './look';

/** All of one width, as they stand under each other. */
export function ShiftPill({ status, className }: { status: ShiftStatusDto; className?: string }) {
  return (
    <span
      style={statusStyle(status)}
      className={cn(
        'inline-grid h-[22px] w-[108px] shrink-0 place-items-center rounded-[4px] bg-[color-mix(in_srgb,var(--row-status)_var(--pill-mix),var(--pill-base))] align-middle text-xs font-medium text-[color-mix(in_srgb,var(--row-status)_var(--pill-text),white)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--row-status)_var(--pill-line),transparent)]',
        className,
      )}
    >
      {SHIFT_STATUS[status].label}
    </span>
  );
}

/** The time a shift runs, ticking. Only this text is drawn again every second. */
export function RunningTime({ shift, offset }: { shift: ShiftDto; offset: number }) {
  return <>{hms(shiftSeconds(shift, useServerNow(offset)) ?? 0)}</>;
}

/** What somebody has to look at. Looks at the clock itself, so that the table does not have to. */
function Warning({ shift, offset }: { shift: ShiftDto; offset: number }) {
  // "Needs approval" is already what the pill says.
  const warnings = shiftWarnings(shift, useServerNow(offset, 30_000)).filter(
    (w) => w.kind !== 'approval',
  );
  if (warnings.length === 0) return null;
  return (
    <span
      title={warnings.map((w) => w.text).join('. ')}
      className="flex min-w-0 items-center gap-1 text-xs font-medium text-warning"
    >
      <TriangleAlertIcon className="size-3.5 shrink-0" />
      <span className="truncate">{warnings[0].text}</span>
    </span>
  );
}

export function ShiftDriver({
  shift,
  offset,
  size = 30,
}: {
  shift: ShiftDto;
  offset: number;
  size?: number;
}) {
  const { drivers } = useDriversStore();
  const { id, name } = shift.driver;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Avatar name={name} src={drivers.find((d) => d.id === id)?.photoUrl} size={size} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium" title={name}>
          {name}
        </span>
        <Warning shift={shift} offset={offset} />
      </span>
    </span>
  );
}

/** A quiet pencil: a person typed this. The words are in the hover text. */
export function ByHand({ text }: { text: string }) {
  return (
    <span role="img" aria-label={text} title={text} className="shrink-0 text-muted-foreground">
      <Icon name="pencil" size={12} />
    </span>
  );
}
