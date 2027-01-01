import type { ReactNode } from 'react';
import type { ColumnDef } from '@/ui';
import type { ShiftDto } from '@/lib/api';
import { businessClock, businessDate, formatInZone } from '@/domain/businessTime';
import { clockSeconds, hms, SHIFT_ORIGIN, shiftDay } from '@/domain/shifts';
import type { ShiftTab } from '../tabs';
import { ShiftActions, type ShiftHandlers } from './ShiftActions';
import { ByHand, RunningTime, ShiftDriver, ShiftPill } from './ShiftParts';

const NONE = <span className="text-muted-foreground">–</span>;

/** One line; the whole of it is in the hover text. */
const text = (value: string | null, full = value) =>
  value ? (
    <span className="block truncate" title={full!}>
      {value}
    </span>
  ) : (
    NONE
  );

/** One line, and a quiet one under it when there is more to say. */
const twoLines = (line: ReactNode, under: string | null | false) => (
  <span className="flex flex-col">
    <span className="flex items-center gap-1">{line}</span>
    {under && <span className="text-xs font-normal text-muted-foreground">{under}</span>}
  </span>
);

const now = () => new Date().toISOString();
const dayUnless = (at: string, than: string) =>
  businessDate(at) !== businessDate(than) && shiftDay(at);

/** `9:02:13 AM`, its day under it when that is not the day of `than`, and a pencil when typed. */
const clock = (at: string, than: string, typed: string | null) =>
  twoLines(
    <>
      <span title={formatInZone(at)}>{clockSeconds(at)}</span>
      {typed && <ByHand text={typed} />}
    </>,
    dayUnless(at, than),
  );

const startedByHand = (s: ShiftDto) =>
  s.startedBy === 'DISPATCH' ? `Start typed by ${s.startedByName}` : null;
const endedByHand = (s: ShiftDto) =>
  s.endedBy === 'DISPATCH' ? `End typed by ${s.endedByName}` : null;
const corrected = (s: ShiftDto) =>
  s.correction ? `Corrected by ${s.correction.by}: ${s.correction.reason}` : null;

/** `Sara (approved)`: the first name is enough here, the rest is in the hover text. */
const allowedBy = (s: ShiftDto) => {
  if (!s.approvedBy) return NONE;
  const how = ` (${SHIFT_ORIGIN[s.origin]})`;
  return text(s.approvedBy.split(' ')[0] + how, s.approvedBy + how);
};

/** The columns of a tab. The driver takes what is left: on a small laptop that must still hold a name. */
export function shiftColumns(
  tab: ShiftTab,
  offset: number,
  on: ShiftHandlers,
): ColumnDef<ShiftDto>[] {
  const driver: ColumnDef<ShiftDto> = {
    key: 'driver',
    header: 'Driver',
    render: (s) => <ShiftDriver shift={s} offset={offset} />,
  };
  const customer: ColumnDef<ShiftDto> = {
    key: 'customer',
    header: 'Customer',
    width: 104,
    render: (s) => text(s.client.name),
  };
  const day: ColumnDef<ShiftDto> = {
    key: 'day',
    header: 'Day',
    width: 72,
    render: (s) => {
      const at = s.startedAt ?? s.plannedStartAt ?? s.requestedAt;
      return <span title={formatInZone(at, { dateStyle: 'full' })}>{shiftDay(at)}</span>;
    },
  };
  const actions = (width: number): ColumnDef<ShiftDto> => ({
    key: 'actions',
    header: '',
    width,
    align: 'right',
    render: (s) => <ShiftActions shift={s} on={on} />,
  });

  switch (tab) {
    case 'waiting':
      return [
        driver,
        customer,
        {
          key: 'status',
          header: 'Status',
          width: 120,
          render: (s) => <ShiftPill status={s.status} />,
        },
        {
          key: 'asked',
          header: 'Asked by',
          width: 118,
          render: (s) =>
            twoLines(
              <span className="truncate" title={s.requestedBy}>
                {s.requestedBy}
              </span>,
              [dayUnless(s.requestedAt, now()), clockSeconds(s.requestedAt)].filter(Boolean).join(', '),
            ),
        },
        {
          key: 'planned',
          header: 'Agreed start',
          width: 100,
          // An agreement, so without seconds.
          render: ({ plannedStartAt: at }) =>
            at ? twoLines(businessClock(at), dayUnless(at, now())) : NONE,
        },
        { key: 'note', header: 'Note', width: 96, render: (s) => text(s.note) },
        actions(182),
      ];
    case 'running':
      return [
        driver,
        customer,
        { key: 'allowed', header: 'Approved by', width: 138, render: allowedBy },
        {
          key: 'started',
          header: 'Started',
          width: 116,
          render: (s) => clock(s.startedAt!, now(), corrected(s) ?? startedByHand(s)),
        },
        {
          key: 'time',
          header: 'Running for',
          width: 98,
          render: (s) => (
            <b role="timer" className="font-semibold">
              <RunningTime shift={s} offset={offset} />
            </b>
          ),
        },
        {
          key: 'orders',
          header: 'Open orders',
          width: 102,
          align: 'center',
          render: (s) => s.openOrders || NONE,
        },
        actions(118),
      ];
    case 'ended':
      return [
        day,
        driver,
        customer,
        {
          key: 'allowed',
          header: 'Approved by',
          width: 100,
          render: (s) => text(s.approvedBy, `${s.approvedBy} (${SHIFT_ORIGIN[s.origin]})`),
        },
        {
          key: 'start',
          header: 'Start',
          width: 114,
          render: (s) => clock(s.startedAt!, s.startedAt!, startedByHand(s)),
        },
        {
          key: 'end',
          header: 'End',
          width: 114,
          render: (s) => clock(s.endedAt!, s.startedAt!, endedByHand(s)),
        },
        {
          key: 'hours',
          header: 'Hours',
          width: 96,
          render: (s) =>
            twoLines(
              <>
                <b className="font-semibold">{hms(s.paidSeconds!)}</b>
                {s.correction && <ByHand text={corrected(s)!} />}
              </>,
              s.breakSeconds > 0 && `${hms(s.breakSeconds)} break`,
            ),
        },
        actions(98),
      ];
    case 'closed':
      return [
        day,
        driver,
        customer,
        {
          key: 'status',
          header: 'What happened',
          width: 128,
          render: (s) => <ShiftPill status={s.status} />,
        },
        { key: 'by', header: 'By', width: 130, render: (s) => text(s.closedBy) },
        { key: 'reason', header: 'Reason', width: 220, render: (s) => text(s.closeReason) },
      ];
  }
}
