import { Avatar, Checkbox, Icon, IconButton } from '@/ui';
import type { MapPinDto } from '@/lib/api';
import { formatInZone } from '@/domain/businessTime';
import { mainNumber } from '@/domain/format';
import { canAssignDriver, type TaskStatus } from '@/domain/status';
import { endAddress, type PlotEnd } from '../state/mapView';

interface TaskRowProps {
  pin: MapPinDto;
  /** The row names the end the map is plotting, so list and pin never disagree. */
  plotEnd: PlotEnd;
  /** Status hue, or the driver's, depending on the colour mode. */
  borderColour: string;
  /**
   * The row whose widget is open on the map. NOT the tick-box — these are two
   * different ideas and fusing them would make opening a task select it.
   */
  selected: boolean;
  /** Ticked for a bulk action. Omit `onToggle` to render a row with no tick-box. */
  checked?: boolean;
  onToggle?: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  onAssign: (taskId: string) => void;
  onEdit: (taskId: string) => void;
  /** The Assigned and Completed tabs show who is carrying it. */
  showDriver: boolean;
}

function timeLabel(pin: MapPinDto): string {
  const iso = pin.deliverBefore ?? pin.pickupAfter;
  if (!iso) return '';
  return formatInZone(
    iso,
    {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    },
    [],
  );
}

/**
 * One sidebar row.
 *
 * The left border is the status (or driver) colour — the spec's main signal for
 * scanning the list. Quick actions appear on hover, which is why the row is a
 * div with a button inside rather than one big button: a button cannot contain
 * other buttons.
 */
export function TaskRow({
  pin,
  plotEnd,
  borderColour,
  selected,
  checked = false,
  onToggle,
  onOpen,
  onAssign,
  onEdit,
  showDriver,
}: TaskRowProps) {
  const unplottable = pin.lat === null;
  const at = endAddress(pin, plotEnd);

  return (
    <div
      className={`group/row relative flex items-center gap-2 border-b py-2 pr-2 pl-3 transition-colors ${
        selected ? 'bg-accent' : checked ? 'bg-primary/5' : 'hover:bg-muted'
      }`}
      style={{ boxShadow: `inset 3px 0 0 0 ${borderColour}` }}
    >
      {onToggle && (
        // Its own control rather than a click on the row: the row body already
        // opens the task, and an operator ticking ten rows must not reframe the
        // map ten times.
        <Checkbox
          checked={checked}
          onChange={() => onToggle(pin.id)}
          style={{ flex: 'none' }}
        />
      )}

      <button
        type="button"
        onClick={() => onOpen(pin.id)}
        className="ix-reset-btn min-w-0 flex-1 text-left"
      >
        <span className="block truncate font-mono text-[10px] uppercase tracking-wide text-muted-foreground">
          {pin.clientName}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="truncate text-sm font-medium text-foreground">{at.line1}</span>
          {unplottable && (
            // These rows are real work with a broken address, so they stay in the
            // list rather than being hidden — but they cannot be plotted.
            <span title="No location — cannot be shown on the map">
              <Icon name="pin" size={12} />
            </span>
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {at.city}
          {at.province ? `, ${at.province}` : ''}
        </span>
        <span className="block truncate text-xs text-muted-foreground">{at.name}</span>
      </button>

      <span className="flex flex-none flex-col items-end gap-1">
        <span className="font-mono text-[10px] text-muted-foreground">{timeLabel(pin)}</span>
        {showDriver && pin.driver && <Avatar name={pin.driver.name} size={22} />}
      </span>

      {/* Quick actions, revealed on hover or keyboard focus. */}
      <span className="absolute right-2 hidden gap-1 group-hover/row:flex group-focus-within/row:flex">
        {/* Failed orders are restarted, not assigned, so one with no driver gets
            Edit. Assigning a Cancelled one leads to Reinstate & assign. */}
        {pin.driver === null && canAssignDriver(pin.status as TaskStatus) ? (
          <IconButton
            size="sm"
            title="Assign driver"
            aria-label={`Assign driver to ${mainNumber(pin)}`}
            onClick={() => onAssign(pin.id)}
          >
            <Icon name="truck" size={14} />
          </IconButton>
        ) : (
          <IconButton
            size="sm"
            title="Edit task"
            aria-label={`Edit ${mainNumber(pin)}`}
            onClick={() => onEdit(pin.id)}
          >
            <Icon name="pencil" size={14} />
          </IconButton>
        )}
      </span>
    </div>
  );
}
