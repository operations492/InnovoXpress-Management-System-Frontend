import { useNavigate } from 'react-router-dom';
import { Icon } from '@/ui';
import { ABOVE_WINDOWS, useWindowOpen } from '@/components/ui/open-windows';
import { cn } from '@/lib/utils';
import { useAlerts } from '@/store/alertsContext';
import type { ShiftDto } from '@/lib/api';
import { AlertCard } from './AlertCard';
import { ShiftNeedCard, ShiftNewsCard } from './ShiftCards';
import type { ShiftNeed } from './shiftPops';
import { MessageCard, UpdateCard } from './UpdateCard';

const PILL =
  'pointer-events-auto inline-flex items-center gap-1.5 rounded-full bg-inverse ring-1 ring-inverse-line px-3 py-1.5 text-xs font-semibold text-on-inverse shadow-md';

/**
 * Pop-ups, bottom right. At most three; the rest are counted in a pill that
 * opens the Alert Centre, or the Shifts page. A pop-up disappears by itself once the alert is
 * claimed, snoozed or resolved by anyone — it is derived from the alert list. So is
 * the card of a customer shift, from the open shifts.
 * Info messages come last, in the places the alerts leave free; a problem with a
 * customer shift gives its place to them for as long as they show.
 *
 * The pop-ups lie over every window, so while one is open whatever stays until
 * someone acts makes room for its buttons: the alerts become the pill alone. On a
 * phone a window fills the bottom of the screen, and there even the pill waits.
 */
export function AlertToasts({
  shifts,
  moreShifts,
  onHideShift,
  onRefuseShift,
}: {
  shifts: ShiftNeed[];
  moreShifts: number;
  onHideShift: (key: string) => void;
  onRefuseShift: (shift: ShiftDto) => void;
}) {
  const ctx = useAlerts();
  const navigate = useNavigate();
  const windowOpen = useWindowOpen();
  if (!ctx || shifts.length + ctx.pops.length + ctx.infoPops.length === 0) return null;
  const waiting = windowOpen ? ctx.pops.length + ctx.morePops : ctx.morePops;
  const waitingShifts = windowOpen ? shifts.length + moreShifts : moreShifts;

  return (
    <div
      {...ABOVE_WINDOWS}
      aria-live="polite"
      // Three long cards are taller than a laptop screen: then it scrolls, and stops
      // below the top bar and its bell. The wide left side holds the cards' shadow.
      className="pointer-events-none fixed bottom-0 right-0 flex max-h-[calc(100dvh-58px)] w-[416px] max-w-full flex-col gap-2.5 overflow-y-auto p-4 sm:w-[432px] sm:pl-8"
      // Above Leaflet's panes (≤ 700); below the @/ui Popover (1100) so the
      // Alert Centre, when opened, sits on top.
      style={{ zIndex: 1000 }}
    >
      {shifts.map((need) => (
        <div key={need.key} className="pointer-events-auto" hidden={windowOpen}>
          <ShiftNeedCard
            need={need}
            ctx={ctx}
            onClose={() => onHideShift(need.key)}
            onRefuse={onRefuseShift}
          />
        </div>
      ))}
      {ctx.pops.map(({ alert, pop }) => (
        // Hidden, not removed: a card keeps its open list for when the window closes.
        <div key={pop.key} className="pointer-events-auto" hidden={windowOpen}>
          <AlertCard
            alert={alert}
            ctx={ctx}
            variant="toast"
            onClose={() => ctx.hidePop(pop.key)}
            onHold={() => ctx.holdPop(pop.key)}
          />
        </div>
      ))}
      {waiting + waitingShifts > 0 && (
        // Sticky: three tall cards on a low screen must not push it below the edge.
        <div
          className={cn(
            'sticky bottom-0 z-[1] flex shrink-0 flex-wrap justify-end gap-1.5 self-end',
            windowOpen && 'max-sm:hidden',
          )}
        >
          {waitingShifts > 0 && (
            // Behind a window it only tells: leaving the page would lose what is typed there.
            <button type="button" disabled={windowOpen} onClick={() => navigate('/shifts')} className={PILL}>
              <Icon name="clock" size={13} />
              {windowOpen
                ? `${waitingShifts} ${waitingShifts === 1 ? 'shift' : 'shifts'}`
                : `+${waitingShifts} more in Shifts`}
            </button>
          )}
          {waiting > 0 && (
            <button
              type="button"
              onClick={() => {
                // On another tab the alerts it counts would not be there.
                ctx.setCentreTab('open');
                ctx.setCentreOpen(true);
              }}
              className={PILL}
            >
              <Icon name="bell" size={13} />
              {windowOpen ? `${waiting} ${waiting === 1 ? 'alert' : 'alerts'}` : `+${waiting} more in Alerts`}
            </button>
          )}
        </div>
      )}
      {ctx.infoPops.map((p) => (
        <div key={p.key} className="pointer-events-auto" hidden={windowOpen && p.type === 'update' && p.held}>
          {p.type === 'update' ? (
            <UpdateCard
              update={p.update}
              ctx={ctx}
              toast
              onClose={() => ctx.hidePop(p.key)}
              onHold={() => ctx.holdPop(p.key)}
            />
          ) : p.type === 'shift' ? (
            <ShiftNewsCard update={p.update} onClose={() => ctx.hidePop(p.key)} />
          ) : (
            <MessageCard message={p.message} ctx={ctx} onClose={() => ctx.hidePop(p.key)} />
          )}
        </div>
      ))}
    </div>
  );
}
