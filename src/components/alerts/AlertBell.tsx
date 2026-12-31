import { useMemo, useState } from 'react';
import { Icon, Popover, Tabs } from '@/ui';
import { useWindowOpen } from '@/components/ui/open-windows';
import { businessClock } from '@/domain/businessTime';
import { minutesSince, type AlertDto } from '@/domain/alerts';
import { useAlerts, type CentreTab } from '@/store/alertsContext';
import { AlertCard } from './AlertCard';
import { DismissAlertModal } from './DismissAlertModal';
import { UpdateCard } from './UpdateCard';

/**
 * The bell in the top bar and the Alert Centre it opens. Operators and admins
 * only — for anyone else useAlerts() is null and this renders nothing.
 */
export function AlertBell() {
  const ctx = useAlerts();
  const windowOpen = useWindowOpen();
  const [dismissing, setDismissing] = useState<AlertDto | null>(null);

  const lists = useMemo(() => {
    if (!ctx) return { open: [], mine: [], resolved: [] };
    const active = ctx.open.filter((a) => a.status !== 'SNOOZED');
    const snoozed = ctx.open.filter((a) => a.status === 'SNOOZED');
    return {
      open: [...active, ...snoozed],
      mine: ctx.open.filter((a) => a.claimedBy?.id === ctx.meId),
      resolved: ctx.resolvedToday,
    };
  }, [ctx]);

  if (!ctx) return null;

  const counted = ctx.open.filter((a) => a.status !== 'SNOOZED');
  const critical = counted.some((a) => a.severity === 'CRITICAL');
  const tab = ctx.centreTab;

  const bell = (
    <button
      type="button"
      aria-label={counted.length ? `Alerts, ${counted.length} open` : 'Alerts'}
      onClick={() => ctx.setCentreOpen(!ctx.centreOpen)}
      className="relative mr-1 rounded-md p-2 text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <Icon name="bell" size={18} />
      {counted.length > 0 && (
        <span
          className="absolute -right-0.5 -top-0.5 grid h-[17px] min-w-[17px] place-items-center rounded-full px-1 text-[10px] font-bold leading-none text-on-accent ring-2 ring-card"
          style={{ background: critical ? 'var(--alert-critical)' : 'var(--accent-fill)' }}
        >
          {counted.length > 99 ? '99+' : counted.length}
        </span>
      )}
    </button>
  );

  const checkedAgo = ctx.meta?.lastRunAt ? minutesSince(ctx.meta.lastRunAt, ctx.nowMs) : null;

  return (
    <>
      <Popover
        open={ctx.centreOpen}
        onClose={() => ctx.setCentreOpen(false)}
        trigger={bell}
        align="right"
        width={440}
        maxHeight={600}
        // The Dismiss window opens from the Centre, so that one lies over it.
        overWindow={windowOpen && !dismissing}
      >
        <div className="flex flex-col">
          <div className="flex items-center justify-between px-4 pb-1 pt-3">
            <span className="text-[15px] font-bold">Alerts</span>
            {ctx.meta && !ctx.meta.checkerStale && checkedAgo !== null && (
              <span className="text-[11.5px] text-muted-foreground">
                checked {checkedAgo < 1 ? 'under a minute' : `${checkedAgo} min`} ago
              </span>
            )}
          </div>
          {ctx.meta?.checkerStale && (
            <div className="mx-3 mb-1 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--alert-warning-soft)', color: 'var(--alert-warning-text)' }}>
              {ctx.meta.lastRunAt
                ? `Alerts haven't been checked since ${businessClock(ctx.meta.lastRunAt)}. Watch the board manually.`
                : 'Alerts are not being checked yet. Watch the board manually.'}
            </div>
          )}
          <div className="px-3">
            <Tabs
              wrap
              value={tab}
              onChange={(k) => ctx.setCentreTab(k as CentreTab)}
              items={[
                { value: 'open', label: 'Open', count: lists.open.length },
                { value: 'mine', label: 'Mine', count: lists.mine.length },
                { value: 'resolved', label: 'Resolved today', count: lists.resolved.length },
                { value: 'updates', label: 'Updates', count: ctx.updates.length },
              ]}
            />
          </div>
          <div className="flex flex-col divide-y">
            {tab === 'updates' ? (
              ctx.updates.length === 0 ? (
                <Empty
                  text={ctx.updatesFailed ? "Couldn't load today's updates." : 'No pickups or deliveries completed yet today.'}
                />
              ) : (
                ctx.updates.map((u) => <UpdateCard key={u.id} update={u} ctx={ctx} />)
              )
            ) : ctx.failed && !ctx.loaded ? (
              <Empty text="Couldn't load alerts. They'll appear as soon as the server answers." />
            ) : lists[tab].length === 0 ? (
              <Empty
                text={
                  tab === 'open'
                    ? 'Nothing needs you right now.'
                    : tab === 'mine'
                      ? "You haven't taken any alerts."
                      : 'Nothing resolved yet today.'
                }
              />
            ) : (
              lists[tab].map((a) => (
                <div key={a.id} className="py-1">
                  <AlertCard
                    alert={a}
                    ctx={ctx}
                    variant={tab === 'resolved' ? 'resolved' : 'row'}
                    onDismiss={tab === 'resolved' ? undefined : setDismissing}
                  />
                </div>
              ))
            )}
          </div>
        </div>
      </Popover>
      {dismissing && (
        <DismissAlertModal
          alert={dismissing}
          busy={ctx.busyId === dismissing.id}
          onCancel={() => setDismissing(null)}
          onConfirm={(reason) => {
            const target = dismissing;
            void ctx.dismiss(target, reason).then((ok) => {
              if (ok) setDismissing(null);
            });
          }}
        />
      )}
    </>
  );
}

function Empty({ text }: { text: string }) {
  return <div className="px-4 py-8 text-center text-sm text-muted-foreground">{text}</div>;
}
