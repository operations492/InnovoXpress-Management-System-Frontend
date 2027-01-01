import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { TriangleAlertIcon } from 'lucide-react';
import { Avatar, Button, Icon, IconButton } from '@/ui';
import type { ShiftDetailDto, ShiftDto, ShiftEventDto } from '@/lib/api';
import { useDriversStore } from '@/store/DriversProvider';
import { businessClock } from '@/domain/businessTime';
import {
  clockSeconds,
  clockUnlessDay,
  hms,
  SHIFT_EVENT,
  SHIFT_ORIGIN,
  shiftDay,
} from '@/domain/shifts';
import { ShiftActions, type ShiftHandlers } from './ShiftActions';
import { RunningTime, ShiftPill } from './ShiftParts';
import { callHref } from './look';

const dayClock = (at: string) => `${shiftDay(at)}, ${clockSeconds(at)}`;

/** Who, for whom, and how long: the part above the map. */
export function ShiftHead({
  shift: s,
  offset,
  on,
  onClose,
}: {
  shift: ShiftDto;
  offset: number;
  on: ShiftHandlers;
  /** Left out in a window, which has its own button for it. */
  onClose?: () => void;
}) {
  const { drivers } = useDriversStore();
  const { id, name, mobile } = s.driver;
  return (
    <div className="flex shrink-0 flex-col gap-3 pb-3">
      <div className="flex items-start gap-3">
        <Avatar name={name} src={drivers.find((d) => d.id === id)?.photoUrl} size={40} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold text-foreground" title={name}>
            {name}
          </h2>
          <p className="flex flex-wrap gap-x-2 text-[13px] text-muted-foreground">
            <span>{s.client.name}</span>
            {mobile && (
              <a href={callHref(mobile)} className="whitespace-nowrap text-primary tabular-nums hover:underline">
                {mobile}
              </a>
            )}
          </p>
        </div>
        <span className="flex items-center gap-2">
          {/* Only as wide as its word: the name needs the room. */}
          <ShiftPill status={s.status} className="w-auto px-2" />
          {onClose && (
            <IconButton size="sm" title="Close" aria-label="Close the details" onClick={onClose}>
              <Icon name="x" size={16} />
            </IconButton>
          )}
        </span>
      </div>

      {s.startedAt && (
        <div className="tabular-nums">
          {/* One that was cancelled while it ran has no hours. */}
          {(s.status === 'RUNNING' || s.paidSeconds !== null) && (
            <p className="mb-1.5 font-display text-[32px] leading-none font-bold tracking-tight text-foreground">
              {s.status === 'RUNNING' ? (
                <span role="timer">
                  <RunningTime shift={s} offset={offset} />
                </span>
              ) : (
                hms(s.paidSeconds!)
              )}
            </p>
          )}
          <p className="text-[13px] text-body">
            {s.endedAt
              ? `${dayClock(s.startedAt)} to ${clockUnlessDay(s.endedAt, s.startedAt)}`
              : `Started ${dayClock(s.startedAt)}`}
            {s.breakSeconds > 0 && `, less a break of ${hms(s.breakSeconds)}`}
          </p>
        </div>
      )}

      <ShiftActions shift={s} on={on} roomy />
    </div>
  );
}

/** Everything else about it: the part under the map. */
export function ShiftFacts({
  shift: s,
  on,
}: {
  shift: ShiftDto | ShiftDetailDto;
  on: ShiftHandlers;
}) {
  const detail = 'events' in s ? s : null;
  const waiting = s.status === 'ASKED' || s.status === 'WAITING' || s.status === 'READY';
  return (
    <div className="flex shrink-0 flex-col gap-4 pt-2 pb-4 text-[13px]">
      {s.issue && (
        <div className="flex items-start gap-2 rounded-md border border-notice-warning-line bg-notice-warning px-3 py-2.5 text-notice-warning-text">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">
              {s.issue.from === 'DRIVER' ? 'The driver reported a problem' : 'Please check the times'}
            </p>
            <p className="break-words whitespace-pre-line">{s.issue.text}</p>
            <p className="mt-0.5 text-xs">{dayClock(s.issue.at)}</p>
          </div>
          <Button
            size="sm"
            className="rounded-[6px] border-control bg-card"
            disabled={on.busyId === s.id}
            onClick={() => on.open('settle', s)}
          >
            Settled
          </Button>
        </div>
      )}

      <dl className="flex flex-col gap-1.5">
        <Fact label="Asked by">{`${s.requestedBy}, ${dayClock(s.requestedAt)}`}</Fact>
        {s.approvedBy && (
          <Fact label="Approved by">
            {`${s.approvedBy} (${SHIFT_ORIGIN[s.origin]}), ${dayClock(s.approvedAt!)}`}
          </Fact>
        )}
        {s.plannedStartAt && (
          <Fact label="Agreed start">
            {`${shiftDay(s.plannedStartAt)}, ${businessClock(s.plannedStartAt)}`}
          </Fact>
        )}
        {waiting && s.expiresAt && <Fact label="Start before">{dayClock(s.expiresAt)}</Fact>}
        {s.note && <Fact label="Note">{s.note}</Fact>}
        {s.startedBy === 'DISPATCH' && <Fact label="Start typed by">{s.startedByName}</Fact>}
        {s.endedBy === 'DISPATCH' && <Fact label="End typed by">{s.endedByName}</Fact>}
        <PhoneTime which="Start" phone={s.startTappedAt} used={s.startedAt} />
        <PhoneTime which="End" phone={s.endTappedAt} used={s.endedAt} />
        {s.correction && (
          <Fact label="Corrected by">
            {`${s.correction.by}, ${dayClock(s.correction.at)}: ${s.correction.reason}`}
          </Fact>
        )}
        {s.closedAt && (
          <Fact label="Closed">
            {[s.closedBy, dayClock(s.closedAt)].filter(Boolean).join(', ')}
            {s.closeReason && `: ${s.closeReason}`}
          </Fact>
        )}
        {detail?.invoice && (
          <Fact label="Invoice">
            <Link
              to={`/finance/invoices/${detail.invoice.id}`}
              className="font-medium text-primary hover:underline"
            >
              {detail.invoice.number}
            </Link>
          </Fact>
        )}
      </dl>

      {detail && (
        <section aria-label="History">
          <h3 className="mb-2 font-semibold text-foreground">History</h3>
          <ol className="flex flex-col">
            {[...detail.events].reverse().map((e) => (
              <Event key={e.id} event={e} />
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline gap-3">
      <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 break-words text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

/** Only when the phone said another time than the one that counts. */
function PhoneTime({
  which,
  phone,
  used,
}: {
  which: 'Start' | 'End';
  phone: string | null;
  used: string | null;
}) {
  if (!phone || phone === used) return null;
  return (
    <Fact label={`${which} on phone`}>
      {clockUnlessDay(phone, used ?? phone)}
      <span className="text-muted-foreground">
        {used ? ` (used: ${clockSeconds(used)})` : ' (not used)'}
      </span>
    </Fact>
  );
}

function Event({ event: e }: { event: ShiftEventDto }) {
  return (
    <li className="relative border-l border-border pb-3 pl-4 last:border-transparent last:pb-0">
      <span
        aria-hidden
        className="absolute top-[5px] -left-[4.5px] size-2 rounded-full bg-control"
      />
      <p className="text-foreground">
        {SHIFT_EVENT[e.kind]}
        {e.kind === 'LATE_TAP' && ` (${String(e.after?.which)})`}
      </p>
      {changesOf(e).map((line) => (
        <p key={line} className="text-body tabular-nums">
          {line}
        </p>
      ))}
      {e.reason && <p className="break-words whitespace-pre-line text-body">{e.reason}</p>}
      <p className="text-xs text-muted-foreground tabular-nums">
        {e.by}, {dayClock(e.at)}
      </p>
    </li>
  );
}

const money = (v: unknown) => `$${Number(v).toFixed(2)}`;

/** What a history line may carry. Anything else in it is not for reading. */
const FIELDS: Record<string, { label: string; show: (value: never, at: string) => string }> = {
  startedAt: { label: 'Start', show: clockUnlessDay },
  endedAt: { label: 'End', show: clockUnlessDay },
  breakSeconds: { label: 'Break', show: hms },
  tappedAt: { label: 'Pressed at', show: clockUnlessDay },
  invoice: { label: 'Invoice', show: String },
  billedSeconds: { label: 'Billed hours', show: hms },
  hourlyRate: { label: 'Rate', show: money },
  amount: { label: 'Amount', show: money },
};

/** `Start 9:02:13 AM → 9:00:00 AM`: what was, what is now, or both when they differ. */
function changesOf({ before, after, at }: ShiftEventDto): string[] {
  return Object.entries(FIELDS).flatMap(([key, { label, show }]) => {
    const say = (value: unknown) => (value ? show(value as never, at) : null);
    const was = say(before?.[key]);
    const is = say(after?.[key]);
    if (before && after) {
      return was === is ? [] : [`${label} ${was ?? 'none'} → ${is ?? 'none'}`];
    }
    const one = was ?? is;
    // The time of the line itself is not worth saying twice.
    return one && one !== clockSeconds(at) ? [`${label} ${one}`] : [];
  });
}
