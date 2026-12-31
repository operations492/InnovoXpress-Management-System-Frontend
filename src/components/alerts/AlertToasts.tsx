import { Icon } from '@/ui';
import { ABOVE_WINDOWS, useWindowOpen } from '@/components/ui/open-windows';
import { cn } from '@/lib/utils';
import { useAlerts } from '@/store/alertsContext';
import { AlertCard } from './AlertCard';
import { MessageCard, UpdateCard } from './UpdateCard';

/**
 * Pop-ups, bottom right. At most three; the rest are counted in a pill that
 * opens the Alert Centre. A pop-up disappears by itself once the alert is
 * claimed, snoozed or resolved by anyone — it is derived from the alert list.
 * Info messages come last, in the places the alerts leave free.
 *
 * The pop-ups lie over every window, so while one is open whatever stays until
 * someone acts makes room for its buttons: the alerts become the pill alone. On a
 * phone a window fills the bottom of the screen, and there even the pill waits.
 */
export function AlertToasts() {
  const ctx = useAlerts();
  const windowOpen = useWindowOpen();
  if (!ctx || (ctx.pops.length === 0 && ctx.infoPops.length === 0)) return null;
  const waiting = windowOpen ? ctx.pops.length + ctx.morePops : ctx.morePops;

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
      {waiting > 0 && (
        <button
          type="button"
          onClick={() => {
            // On another tab the alerts it counts would not be there.
            ctx.setCentreTab('open');
            ctx.setCentreOpen(true);
          }}
          // Sticky: three tall cards on a low screen must not push it below the edge.
          className={cn(
            'pointer-events-auto sticky bottom-0 z-[1] inline-flex shrink-0 items-center gap-1.5 self-end rounded-full bg-inverse ring-1 ring-inverse-line px-3 py-1.5 text-xs font-semibold text-on-inverse shadow-md',
            windowOpen && 'max-sm:hidden',
          )}
        >
          <Icon name="bell" size={13} />
          {windowOpen ? `${waiting} ${waiting === 1 ? 'alert' : 'alerts'}` : `+${waiting} more in Alerts`}
        </button>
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
          ) : (
            <MessageCard message={p.message} ctx={ctx} onClose={() => ctx.hidePop(p.key)} />
          )}
        </div>
      ))}
    </div>
  );
}
