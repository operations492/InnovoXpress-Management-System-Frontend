/* The windows that create a shift, and those that set its times by hand. */
import { useId, useState, type ReactNode } from 'react';
import { Button, Input, Modal, Select, Tabs, Textarea } from '@/ui';
import { api, type ShiftAnswer, type ShiftDto } from '@/lib/api';
import { businessTimeZone } from '@/domain/businessTime';
import { clockUnlessDay, hms, shiftSeconds } from '@/domain/shifts';
import type { Driver } from '@/domain/driver';
import { Field } from '@/features/drivers/components/DriverLoginFields';
import { useShiftCustomers } from '../history';
import { useOpenShiftOf, useServerNow } from '../live';
import { breakOf, momentOf, today, typedOf, type Typed } from '../typed';
import { useShiftActions } from '../useShiftActions';
import { DriverPicker } from './DriverPicker';
import { MIN_REASON } from './ReasonDialog';

interface FormWindowProps {
  title: string;
  confirm: string;
  /** What must be filled in first, apart from what the browser checks by itself. */
  ready: boolean;
  act: () => Promise<ShiftAnswer>;
  /** What is said when it worked. */
  said: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * A form in a window. The browser checks the fields when it is sent: a time of which only
 * the hour was typed reads as empty, and would otherwise silently mean "now".
 */
function FormWindow({ title, confirm, ready, act, said, onClose, children }: FormWindowProps) {
  const id = useId();
  const { attempt, busyId } = useShiftActions();
  const [refused, setRefused] = useState<string | null>(null);
  const saving = busyId !== null;

  const send = async () => {
    const why = await attempt('form', act, said);
    setRefused(why);
    if (why === null) onClose();
  };

  return (
    <Modal
      open
      title={title}
      onClose={onClose}
      width={480}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            Back
          </Button>
          <Button variant="primary" size="sm" type="submit" form={id} disabled={!ready || saving}>
            {saving ? 'Saving…' : confirm}
          </Button>
        </div>
      }
    >
      <form
        id={id}
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {children}
        {refused && (
          <p role="alert" className="rounded-md bg-destructive/5 px-3 py-2 text-xs text-destructive">
            {refused}
          </p>
        )}
      </form>
    </Modal>
  );
}

/** `Toronto time`: the zone that every time here is typed in. */
const zone = () => `${businessTimeZone().split('/').pop()!.replace(/_/g, ' ')} time`;

/** A day and a time to the second. `empty`: what leaving the time empty means, if it may be. */
function TimeField({
  label,
  value,
  onChange,
  empty,
}: {
  label: string;
  value: Typed;
  onChange: (value: Typed) => void;
  empty?: string;
}) {
  // Another day without a time means nothing.
  const mayBeEmpty = empty !== undefined && value.date === today().date;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-muted-foreground">
        {label}, {zone()}
        {!empty && <span className="text-primary"> *</span>}
      </legend>
      <div className="grid grid-cols-2 gap-2">
        <Input
          type="date"
          aria-label={`${label}: day`}
          required
          value={value.date}
          onChange={(e) => onChange({ ...value, date: e.target.value })}
        />
        <Input
          type="time"
          step={1}
          aria-label={`${label}: time`}
          required={!mayBeEmpty}
          value={value.time}
          onChange={(e) => onChange({ ...value, time: e.target.value })}
        />
      </div>
      {empty && <p className="mt-1 text-[11px] text-muted-foreground">{empty}</p>}
    </fieldset>
  );
}

function BreakField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Break, not paid" hint="Hours, minutes and seconds, like 0:30:00.">
      <Input
        inputMode="numeric"
        placeholder="0:00:00"
        pattern="\d{1,2}:[0-5]\d(:[0-5]\d)?"
        title="Hours, minutes and seconds, like 0:30:00"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}

function ReasonField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Field label="Reason" required hint="It is kept with the shift.">
      <Textarea rows={2} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

const hasReason = (reason: string) => reason.trim().length >= MIN_REASON;

/** The hours as they will be saved. Without an end they run on until now. */
function Hours({
  start,
  end,
  breakSeconds,
  was,
  offset,
}: {
  start: string;
  end: string | null;
  breakSeconds: number;
  /** The shift before it is corrected. */
  was?: ShiftDto;
  offset: number;
}) {
  const now = useServerNow(offset);
  const until = end === null ? now : Date.parse(end);
  const seconds = Math.floor((until - Date.parse(start)) / 1000) - breakSeconds;
  const before = was && shiftSeconds(was, now)!;
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 rounded-md bg-soft px-3 py-2 text-sm text-body tabular-nums">
      {end === null ? 'Hours so far' : 'Hours'}
      {seconds < 0 ? (
        <span className="text-danger">The end is before the start, or the break is too long</span>
      ) : (
        <>
          {before !== undefined && before !== seconds && (
            <>
              <span>{hms(before)}</span>
              <span aria-label="becomes">→</span>
            </>
          )}
          <b className="text-base font-semibold text-foreground">{hms(seconds)}</b>
        </>
      )}
    </p>
  );
}

/** The customer and the driver of a new shift. */
function useWhoAndWhere(blocked: (driver: Driver) => string | null) {
  const customers = useShiftCustomers().data ?? [];
  const [picked, setPicked] = useState('');
  const [chosen, setChosen] = useState<Driver | null>(null);
  const driver = chosen && !blocked(chosen) ? chosen : null;
  const clientId = picked || (customers.length === 1 ? customers[0].id : '');
  const fields = (
    <>
      <Field label="Customer" required>
        <Select
          required
          placeholder={customers.length === 1 ? undefined : 'Pick a customer'}
          value={clientId}
          options={customers.map((c) => ({ value: c.id, label: c.name }))}
          onChange={(e) => setPicked(e.target.value)}
        />
      </Field>
      <DriverPicker value={driver?.id ?? null} onChange={setChosen} blocked={blocked} />
    </>
  );
  return { clientId, driver, fields };
}

export function AskForm({ onClose }: { onClose: () => void }) {
  const openShifts = useOpenShiftOf();
  const { clientId, driver, fields } = useWhoAndWhere((d) => {
    if (!d.active) return 'Deactivated';
    if (!d.loginEmail) return 'No app login';
    return openShifts.has(d.id) ? 'Has an open shift' : null;
  });
  const [planned, setPlanned] = useState<Typed>(today);
  const [note, setNote] = useState('');
  return (
    <FormWindow
      title="Ask a driver"
      confirm={driver ? `Ask ${driver.name}` : 'Ask'}
      ready={clientId !== '' && driver !== null}
      act={() =>
        api.askForShift({
          clientId,
          driverId: driver!.id,
          plannedStartAt: momentOf(planned),
          note: note.trim() || undefined,
        })
      }
      said={`Asked ${driver?.name}`}
      onClose={onClose}
    >
      {fields}
      <TimeField
        label="Agreed start"
        value={planned}
        onChange={setPlanned}
        empty="It may stay empty."
      />
      <Field label="Note for the driver">
        <Textarea rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormWindow>
  );
}

const ADD_TABS = [
  { value: 'now', label: 'Running now' },
  { value: 'whole', label: 'A whole shift' },
];

export function AddForm({ offset, onClose }: { offset: number; onClose: () => void }) {
  const [mode, setMode] = useState('now');
  const running = mode === 'now';
  const openShifts = useOpenShiftOf();
  // A shift that is over can also be added for somebody who has left, or is on another one.
  const { clientId, driver, fields } = useWhoAndWhere((d) => {
    if (!running) return null;
    if (!d.active) return 'Deactivated';
    return openShifts.has(d.id) ? 'Has an open shift' : null;
  });
  const [start, setStart] = useState<Typed>(today);
  const [end, setEnd] = useState<Typed>(today);
  const [pause, setPause] = useState('');
  const [reason, setReason] = useState('');
  const startedAt = momentOf(start);
  const endedAt = momentOf(end);
  return (
    <FormWindow
      title="Add a shift by hand"
      confirm="Add shift"
      ready={clientId !== '' && driver !== null && hasReason(reason)}
      act={() =>
        api.addShiftByHand({
          clientId,
          driverId: driver!.id,
          startedAt: startedAt ?? new Date(Date.now() + offset).toISOString(),
          ...(running ? {} : { endedAt, breakSeconds: breakOf(pause) }),
          reason: reason.trim(),
        })
      }
      said={running ? 'Shift started' : 'Shift added'}
      onClose={onClose}
    >
      <Tabs items={ADD_TABS} value={mode} onChange={setMode} />
      {fields}
      <TimeField
        label="Started"
        value={start}
        onChange={setStart}
        empty={running ? 'An empty time means now.' : undefined}
      />
      {!running && (
        <>
          <TimeField label="Ended" value={end} onChange={setEnd} />
          <BreakField value={pause} onChange={setPause} />
          {startedAt && endedAt && (
            <Hours start={startedAt} end={endedAt} breakSeconds={breakOf(pause)} offset={offset} />
          )}
        </>
      )}
      <ReasonField value={reason} onChange={setReason} />
    </FormWindow>
  );
}

interface ShiftFormProps {
  shift: ShiftDto;
  offset: number;
  onClose: () => void;
}

export function StartForm({ shift: s, onClose }: Omit<ShiftFormProps, 'offset'>) {
  const [start, setStart] = useState<Typed>(today);
  const [reason, setReason] = useState('');
  return (
    <FormWindow
      title={`Start by hand: ${s.driver.name}`}
      confirm="Start shift"
      ready={hasReason(reason)}
      act={() => api.startShift(s.id, { at: momentOf(start), reason: reason.trim() })}
      said="Shift started"
      onClose={onClose}
    >
      <p className="text-sm text-body">
        The {s.client.name} shift runs from this time.
        {s.status === 'WAITING' && ' This also approves it.'}
      </p>
      <TimeField
        label="Started"
        value={start}
        onChange={setStart}
        empty="An empty time means now."
      />
      <ReasonField value={reason} onChange={setReason} />
    </FormWindow>
  );
}

export function EndForm({ shift: s, offset, onClose }: ShiftFormProps) {
  const [end, setEnd] = useState<Typed>(today);
  const [pause, setPause] = useState(s.breakSeconds ? hms(s.breakSeconds) : '');
  const [reason, setReason] = useState('');
  const endedAt = momentOf(end);
  const breakSeconds = breakOf(pause);
  return (
    <FormWindow
      title={`End now: ${s.driver.name}`}
      confirm="End shift"
      ready={hasReason(reason)}
      act={() =>
        api.endShift(s.id, {
          at: endedAt,
          breakSeconds: breakSeconds === s.breakSeconds ? undefined : breakSeconds,
          reason: reason.trim(),
          version: s.version,
        })
      }
      said="Shift ended"
      onClose={onClose}
    >
      <p className="text-sm text-body tabular-nums">
        Started {clockUnlessDay(s.startedAt!, new Date().toISOString())}
      </p>
      <TimeField label="Ended" value={end} onChange={setEnd} empty="An empty time means now." />
      <BreakField value={pause} onChange={setPause} />
      <Hours start={s.startedAt!} end={endedAt ?? null} breakSeconds={breakSeconds} offset={offset} />
      <ReasonField value={reason} onChange={setReason} />
    </FormWindow>
  );
}

export function CorrectForm({ shift: s, offset, onClose }: ShiftFormProps) {
  const [start, setStart] = useState(() => typedOf(s.startedAt!));
  const [end, setEnd] = useState(() => (s.endedAt ? typedOf(s.endedAt) : null));
  const [pause, setPause] = useState(() => (s.breakSeconds ? hms(s.breakSeconds) : ''));
  const [reason, setReason] = useState('');
  const startedAt = changed(start, s.startedAt!);
  const endedAt = end && s.endedAt ? changed(end, s.endedAt) : undefined;
  const breakSeconds = breakOf(pause);
  return (
    <FormWindow
      title={`Correct times: ${s.driver.name}`}
      confirm="Save times"
      ready={hasReason(reason)}
      act={() =>
        api.correctShift(s.id, {
          startedAt,
          endedAt,
          breakSeconds: breakSeconds === s.breakSeconds ? undefined : breakSeconds,
          reason: reason.trim(),
          version: s.version,
        })
      }
      said="Times corrected"
      onClose={onClose}
    >
      <TimeField label="Started" value={start} onChange={setStart} />
      {end && <TimeField label="Ended" value={end} onChange={setEnd} />}
      <BreakField value={pause} onChange={setPause} />
      <Hours
        start={startedAt ?? s.startedAt!}
        end={endedAt ?? s.endedAt}
        breakSeconds={breakSeconds}
        was={s}
        offset={offset}
      />
      <ReasonField value={reason} onChange={setReason} />
    </FormWindow>
  );
}

/**
 * The typed moment, if it is another one. What nobody touched is not sent: in the hour that
 * the clock goes back, the same wall time stands for two moments.
 */
function changed(typed: Typed, was: string): string | undefined {
  const before = typedOf(was);
  return typed.date === before.date && typed.time === before.time ? undefined : momentOf(typed);
}
