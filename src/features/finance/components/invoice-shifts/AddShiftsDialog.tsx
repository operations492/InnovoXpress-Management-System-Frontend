import { useState } from 'react';
import { Button, Checkbox, Input, Modal, Select } from '@/ui';
import { cn } from '@/lib/utils';
import { clockSeconds, clockUnlessDay, hms, shiftDay } from '@/domain/shifts';
import { RANGES, rangeFor, type RangeKey } from '../../dateRanges';
import { NUM } from '../invoice-panel/invoiceUi';
import { ShiftMarks } from './ShiftMarks';
import { money } from './shiftMoney';
import { useShiftCandidates } from './useShiftCandidates';

/** Shifts are found by the day they started on, so the rolling 24 hours are left out. */
const DAY_RANGES = RANGES.filter((r) => r.value !== 'last24');
/** The most the server lists, and takes, at once. */
const LIMIT = 500;
const ROW =
  'grid min-w-[620px] grid-cols-[28px_minmax(0,1fr)_48px_190px_92px_84px] items-start gap-2 border-b px-3 py-2 text-[12px] last:border-b-0';
const MESSAGE = 'py-6 text-center text-[12px]';

/** Picks ended shifts of this customer. Mount it to open it. */
export function AddShiftsDialog({
  client,
  busy,
  onClose,
  onAdd,
}: {
  client: { id: string; name: string };
  busy: boolean;
  onClose: () => void;
  onAdd: (shiftIds: string[]) => void;
}) {
  const [range, setRange] = useState<RangeKey>('all');
  const [custom, setCustom] = useState(rangeFor('last30'));
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  const rangeError =
    range !== 'custom'
      ? null
      : !custom.from || !custom.to
        ? 'Pick a start and an end date.'
        : custom.from > custom.to
          ? 'The start date must not be after the end date.'
          : null;
  const days = range === 'all' ? {} : range === 'custom' ? custom : rangeFor(range);
  const list = useShiftCandidates(client.id, days, !rangeError);

  const shifts = list.data?.data ?? [];
  const noRate = list.data?.hourlyRate === null;
  // Only what is listed counts: a shift that was billed elsewhere meanwhile drops out.
  const chosen = shifts.filter((s) => picked.has(s.id));
  const seconds = chosen.reduce((sum, s) => sum + s.billedSeconds, 0);
  const amount = chosen.reduce((sum, s) => sum + s.amount, 0);
  const all = shifts.length > 0 && chosen.length === shifts.length;

  const tick = (id: string, on: boolean) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <Modal
      open
      title="Add driver shifts to this invoice"
      width={760}
      onClose={onClose}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          <span className={cn(NUM, 'text-[12px] text-muted-foreground')}>
            {chosen.length} selected · {hms(seconds)}
            {!noRate && ` · ${money(amount)} before tax`}
          </span>
          <div className="ml-auto flex shrink-0 gap-2">
            <Button variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={busy || chosen.length === 0}
              onClick={() => onAdd(chosen.map((s) => s.id))}
            >
              Add {chosen.length} shift{chosen.length === 1 ? '' : 's'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3 py-3 sm:p-4">
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-muted-foreground">
              Started
            </span>
            <Select
              value={range}
              onChange={(e) => setRange(e.target.value as RangeKey)}
              options={DAY_RANGES.map((r) => ({ value: r.value, label: r.label }))}
              style={{ width: 170 }}
            />
          </label>
          {range === 'custom' && (
            <>
              <Input
                type="date"
                aria-label="From"
                value={custom.from}
                onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))}
                style={{ width: 150 }}
              />
              <Input
                type="date"
                aria-label="To"
                value={custom.to}
                onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))}
                style={{ width: 150 }}
              />
            </>
          )}
        </div>

        {noRate && (
          <p className="text-[12px] text-hint-warning-strong">
            {client.name} has no hourly rate yet. Set it under Finance, Clients first, or add the
            shifts now and set the rate on each one.
          </p>
        )}

        {rangeError ? (
          <p className={cn(MESSAGE, 'text-destructive')}>{rangeError}</p>
        ) : list.isError ? (
          <div className={cn(MESSAGE, 'flex flex-col items-center gap-2 text-destructive')}>
            <span>Could not load the shifts: {list.error.message}</span>
            <Button variant="utility" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        ) : shifts.length === 0 ? (
          // Never claim "no shifts" from a list that is being read again.
          <p className={cn(MESSAGE, 'text-muted-foreground')}>
            {list.isFetching
              ? 'Loading shifts…'
              : 'No ended shifts are waiting for an invoice in that range.'}
          </p>
        ) : (
          <>
            {shifts.length === LIMIT && (
              <p className="text-[12px] text-muted-foreground">
                Showing the oldest {LIMIT} shifts. Narrow the dates to see the rest.
              </p>
            )}
            <div className="max-h-[360px] overflow-auto rounded-md border">
              <div className="sticky top-0 z-10 border-b bg-muted px-3 py-2 text-muted-foreground">
                <Checkbox
                  checked={all}
                  label={`Select all ${shifts.length}`}
                  onChange={() => setPicked(all ? new Set() : new Set(shifts.map((s) => s.id)))}
                />
              </div>
              {shifts.map((s) => (
                <div key={s.id} className={ROW}>
                  <Checkbox
                    checked={picked.has(s.id)}
                    aria-label={`${s.driver.name}, ${shiftDay(s.startedAt)}`}
                    onChange={(e) => tick(s.id, e.target.checked)}
                  />
                  <div className="min-w-0">
                    <span className="block truncate font-medium text-foreground">
                      {s.driver.name}
                    </span>
                    {s.issue && !s.issue.resolvedAt && (
                      <span className="line-clamp-2 break-words text-[11px] text-hint-warning-strong">
                        {s.issue.text}
                      </span>
                    )}
                    <ShiftMarks shift={s} />
                  </div>
                  <span>{shiftDay(s.startedAt)}</span>
                  <span className="tabular-nums">
                    {clockSeconds(s.startedAt)} – {clockUnlessDay(s.endedAt, s.startedAt)}
                  </span>
                  <span className={cn(NUM, 'text-right')}>
                    {hms(s.billedSeconds)}
                    {s.breakSeconds > 0 && (
                      <span className="block text-[11px] text-muted-foreground">
                        {hms(s.breakSeconds)} break
                      </span>
                    )}
                  </span>
                  <span className={cn(NUM, 'text-right font-semibold')}>
                    {noRate ? '–' : money(s.amount)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}
