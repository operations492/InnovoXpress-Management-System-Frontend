import { useState } from 'react';
import type { DashboardDto } from '@/lib/api';
import { decimal } from '@/domain/format';
import { cn } from '@/lib/utils';
import { CardFrame } from '../CardFrame';
import { useCard } from '../useDashboard';

type Day = DashboardDto['history'][number];

const pick = (d: DashboardDto) => d.history;

const SERIES = [
  { key: 'created', label: 'Created', color: 'var(--chart-created)' },
  { key: 'completed', label: 'Completed', color: 'var(--chart-completed)' },
] as const;

export function HistoryCard() {
  const { data, failed } = useCard(pick);
  return (
    <CardFrame title="Task History" loading={!data} failed={failed} empty={data?.length === 0}>
      {data && data.length > 0 && <Chart days={data} />}
    </CardFrame>
  );
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "2026-12-28" -> "Mon 28". Already a day of the business's calendar, so no zone touches it. */
function dayName(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()}`;
}

/** The grid lines from 0 up, three or four of them, whole numbers only. */
function ticksFor(max: number): number[] {
  let step = 1;
  for (let power = 1; step * 3 < max; power *= 10) {
    step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => Number.isInteger(s) && s * 3 >= max) ?? step;
  }
  const count = Math.max(2, Math.ceil(max / step));
  return Array.from({ length: count + 1 }, (_, i) => i * step);
}

/**
 * The lines are drawn in a 100 x 100 box stretched over the card; everything that
 * must keep its shape (text, points) is HTML placed by the same percentages. So
 * it follows any card size without being measured.
 */
function Chart({ days }: { days: Day[] }) {
  const [active, setActive] = useState<number | null>(null);
  const shown = active === null ? undefined : days[active];

  const ticks = ticksFor(Math.max(...days.flatMap((d) => [d.created, d.completed])));
  const top = ticks[ticks.length - 1]!;
  const x = (i: number) => ((i + 0.5) / days.length) * 100;
  const y = (n: number) => 100 - (n / top) * 100;

  return (
    <div className="flex h-full min-h-[120px] flex-col">
      <div className="flex shrink-0 gap-4 text-xs text-foreground" aria-hidden>
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5">
            <span className="size-2 rounded-full" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>

      <div className="mt-2.5 flex min-h-0 flex-1 text-xs text-muted-foreground tabular-nums">
        <div className="relative mb-[22px] shrink-0" style={{ width: `${decimal(top).length + 1}ch` }} aria-hidden>
          {ticks.map((t) => (
            <span
              key={t}
              className="absolute right-[1ch] translate-y-1/2 leading-none"
              style={{ bottom: `${(t / top) * 100}%` }}
            >
              {decimal(t)}
            </span>
          ))}
        </div>

        <div className="relative min-w-0 flex-1">
          <div className="absolute inset-x-0 top-0 bottom-[22px]" aria-hidden>
            {ticks.map((t) => (
              <span
                key={t}
                className="absolute inset-x-0 h-px translate-y-1/2 bg-border"
                style={{ bottom: `${(t / top) * 100}%` }}
              />
            ))}
            {active !== null && (
              <span className="absolute inset-y-0 w-px bg-muted-foreground/40" style={{ left: `${x(active)}%` }} />
            )}
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
              {SERIES.map((s) => {
                const line = days.map((d, i) => `${i ? 'L' : 'M'}${x(i)} ${y(d[s.key])}`).join('');
                return (
                  <g key={s.key}>
                    <path d={`${line}L${x(days.length - 1)} 100L${x(0)} 100Z`} fill={s.color} fillOpacity="var(--chart-area)" />
                    <path
                      d={line}
                      fill="none"
                      stroke={s.color}
                      strokeWidth={2}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </g>
                );
              })}
            </svg>
            {SERIES.map((s) =>
              days.map((d, i) => (
                <span
                  key={s.key + d.day}
                  className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-card"
                  style={{ left: `${x(i)}%`, top: `${y(d[s.key])}%`, background: s.color }}
                />
              )),
            )}
          </div>

          {/* The whole column answers to the mouse, not only the points. */}
          <div className="absolute inset-0 flex">
            {days.map((d, i) => (
              <div
                key={d.day}
                role="img"
                tabIndex={0}
                aria-label={`${dayName(d.day)}: ${d.created} created, ${d.completed} completed`}
                className="flex min-w-0 flex-1 items-end justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
              >
                <span className="truncate leading-none" aria-hidden>
                  {dayName(d.day)}
                </span>
              </div>
            ))}
          </div>

          {shown && active !== null && (
            <div
              role="tooltip"
              // Beside the day, on the side with room.
              className={cn(
                'pointer-events-none absolute top-0 z-[2] rounded-md border border-border bg-card px-2.5 py-1.5 whitespace-nowrap text-foreground',
                active < days.length / 2 ? 'ml-2.5' : 'mr-2.5',
              )}
              style={active < days.length / 2 ? { left: `${x(active)}%` } : { right: `${100 - x(active)}%` }}
            >
              <div className="font-medium">{dayName(shown.day)}</div>
              {SERIES.map((s) => (
                <div key={s.key} className="mt-0.5 flex items-center gap-1.5">
                  <span className="size-2 rounded-full" style={{ background: s.color }} />
                  <span className="mr-3 flex-1 text-muted-foreground">{s.label}</span>
                  <span className="font-semibold">{decimal(shown[s.key])}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <table className="sr-only">
        <caption>Orders created and completed per day</caption>
        <thead>
          <tr>
            <th>Day</th>
            {SERIES.map((s) => (
              <th key={s.key}>{s.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((d) => (
            <tr key={d.day}>
              <th scope="row">{dayName(d.day)}</th>
              <td>{d.created}</td>
              <td>{d.completed}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
