import { useMemo, useState } from 'react';
import { AlertCard, SEVERITY_STYLE } from '@/components/alerts/AlertCard';
import { businessClock } from '@/domain/businessTime';
import { alertTitle } from '@/domain/alerts';
import type { AlertDto, AlertSeverity } from '@/domain/alerts';
import { useAlerts } from '@/store/alertsContext';
import type { AlertsValue } from '@/store/alertsContext';
import { CardFrame } from '../CardFrame';
import { useSample } from '../useDashboard';

const TITLE = 'Alerts';
/** Each one has its own buttons and is drawn again every 30 seconds; the rest are in the Alert Centre. */
const MOST = 30;

/** Uses the alerts every page already has: no request of its own. */
export function AlertsCard() {
  const sample = useSample();
  const ctx = useAlerts();
  if (sample) return <SampleAlerts />;
  return ctx ? <LiveAlerts ctx={ctx} /> : <CardFrame title={TITLE} empty />;
}

interface Chip {
  rule: string;
  count: number;
  severity: AlertSeverity;
}

function chipsOf(alerts: AlertDto[]): Chip[] {
  const byRule = new Map<string, Chip>();
  for (const a of alerts) {
    const chip = byRule.get(a.rule) ?? { rule: a.rule, count: 0, severity: 'WARNING' };
    chip.count += 1;
    if (a.severity === 'CRITICAL') chip.severity = 'CRITICAL';
    byRule.set(a.rule, chip);
  }
  const rank = (c: Chip) => (c.severity === 'CRITICAL' ? 0 : 1);
  return [...byRule.values()].sort((a, b) => rank(a) - rank(b));
}

function LiveAlerts({ ctx }: { ctx: AlertsValue }) {
  const [picked, setPicked] = useState<string | null>(null);
  // Snoozed ones are not counted here either, so the card agrees with the bell.
  const alerts = useMemo(() => ctx.open.filter((a) => a.status !== 'SNOOZED'), [ctx.open]);
  const chips = useMemo(() => chipsOf(alerts), [alerts]);
  // The last alert of the picked kind can go away; then there is nothing to filter by.
  const rule = chips.some((c) => c.rule === picked) ? picked : null;
  const shown = rule ? alerts.filter((a) => a.rule === rule) : alerts;

  // `loaded` turns false when a later refresh fails, but the alerts are still there.
  const everLoaded = ctx.loaded || ctx.meta !== null;
  const stale = ctx.meta?.checkerStale ?? false;

  return (
    <CardFrame
      title={TITLE}
      more={() => {
        ctx.setCentreTab('open');
        ctx.setCentreOpen(true);
      }}
      loading={!everLoaded}
      failed={!everLoaded && ctx.failed}
      // Without a running check, "No data found" would read as "all is well".
      empty={alerts.length === 0 && !stale}
      flush
    >
      {stale && (
        <div className="mx-3 mt-2 rounded-lg px-3 py-2 text-[12.5px]" style={{ background: 'var(--alert-warning-soft)', color: 'var(--alert-warning-text)' }}>
          {ctx.meta?.lastRunAt
            ? `Alerts haven't been checked since ${businessClock(ctx.meta.lastRunAt)}. Watch the board manually.`
            : 'Alerts are not being checked yet. Watch the board manually.'}
        </div>
      )}
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
          {chips.map((c) => (
            <button
              key={c.rule}
              type="button"
              aria-pressed={c.rule === rule}
              onClick={() => setPicked(c.rule === rule ? null : c.rule)}
              className="cursor-pointer rounded-full border-[1.5px] border-transparent px-2 py-0.5 text-xs font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:border-current"
              style={{ background: SEVERITY_STYLE[c.severity].soft, color: SEVERITY_STYLE[c.severity].text }}
            >
              {alertTitle(c.rule)} <span className="tabular-nums">{c.count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-col divide-y divide-border">
        {shown.slice(0, MOST).map((a) => (
          <div key={a.id} className="py-1">
            <AlertCard alert={a} ctx={ctx} variant="row" />
          </div>
        ))}
        {shown.length > MOST && (
          <p className="px-3 py-2.5 text-xs text-muted-foreground">
            Showing {MOST} of {shown.length}. View more opens them all.
          </p>
        )}
      </div>
    </CardFrame>
  );
}

const EXAMPLES: { rule: string; severity: AlertSeverity; age: string }[] = [
  { rule: 'LATE_DELIVERY', severity: 'CRITICAL', age: '25 min ago' },
  { rule: 'NEEDS_DRIVER', severity: 'WARNING', age: '8 min ago' },
  { rule: 'LONG_WAIT', severity: 'WARNING', age: '3 min ago' },
];

function SampleAlerts() {
  return (
    <CardFrame title={TITLE}>
      {EXAMPLES.map((e) => (
        <div key={e.rule} className="flex min-h-[37px] items-center gap-2.5 px-2">
          <span
            aria-hidden
            className="size-2.5 shrink-0 rounded-full"
            style={{ background: SEVERITY_STYLE[e.severity].stripe }}
          />
          <span className="min-w-0 flex-1 truncate">{alertTitle(e.rule)}</span>
          <span className="shrink-0 text-xs text-muted-foreground">{e.age}</span>
        </div>
      ))}
    </CardFrame>
  );
}
