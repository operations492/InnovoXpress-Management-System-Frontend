import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Checkbox, Modal, Select, StatusChip, Textarea } from '@/ui';
import { useToast } from '@/components/Toast';
import { api } from '@/lib/api';
import type { DriverDto, EarlierProofDto, OverrideResultDto, PodLegDto } from '@/lib/api';
import { cn } from '@/lib/utils';
import { businessClock, businessDate, businessTodayISO } from '@/domain/businessTime';
import { mainNumber } from '@/domain/format';
import { ALL_STATUSES, STATUS_META, isClosedOff, needsDriver, statusLabel, stepOf } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import type { Task } from '@/domain/types';
import { OPS_REASON_MAX, OPS_REASON_MIN, formatOpsTime } from '@/features/opsLog/opsLogFormat';
import { BOARD_LIST_KEY, CONSIGNMENTS_KEY, DRIVERS_KEY } from '@/store/TasksProvider';
import { requestProblem, useOverrideStatus } from '../hooks/useOverrideStatus';
import { OrderTitle } from './OrderTitle';

export interface ChangeStatusModalProps {
  open: boolean;
  /** One order or many. */
  tasks: Task[];
  onClose: () => void;
  /**
   * After every run, also one that left orders unchanged: the window then stays
   * open and lists them. It says what happened itself, so a page needs no toast.
   */
  onDone?: (result: OverrideResultDto) => void;
  /** What the window opens with, e.g. from a Restart shortcut. */
  initial?: { status?: TaskStatus; reason?: string };
}

/**
 * Dispatch sets the status of one order or many, forward or back, with a reason.
 *
 * It starts with the first orders it is given and ends only when closed: an order
 * may still be loading when the window is asked for, and a page may drop orders
 * from `tasks` once they have changed.
 */
export function ChangeStatusModal(props: ChangeStatusModalProps) {
  const [started, setStarted] = useState(false);
  const show = props.open && (started || props.tasks.length > 0);
  if (started !== show) setStarted(show);
  return show ? <ChangeStatusWindow {...props} /> : null;
}

type Leg = PodLegDto['leg'];
const LEG_LABEL: Record<Leg, string> = { PICKUP: 'pickup', DELIVERY: 'delivery' };

const orderCount = (n: number) => `${n} ${n === 1 ? 'order' : 'orders'}`;

/** The proofs a move to this status puts into history: those of the stops still to come. */
function legsArchived(status: TaskStatus): Leg[] {
  if (isClosedOff(status) || status === 'DELIVERED') return [];
  return stepOf(status) < stepOf('PICKED_UP') ? ['PICKUP', 'DELIVERY'] : ['DELIVERY'];
}

/** The stops this status counts as done, which are the ones an earlier proof can serve. */
function legsDone(status: TaskStatus | null): Leg[] {
  if (!status || stepOf(status) < stepOf('PICKED_UP')) return [];
  return status === 'DELIVERED' ? ['PICKUP', 'DELIVERY'] : ['PICKUP'];
}

function warningsFor(moving: Task[], status: TaskStatus, many: boolean): string[] {
  const out: string[] = [];
  const [only] = moving;
  if (!only) return out;

  const withDriver = moving.filter((t) => t.driverId).length;
  if (status === 'UNASSIGNED' && withDriver > 0) {
    out.push(
      many
        ? `${withDriver} ${withDriver === 1 ? 'has a driver, who' : 'have a driver, who'} will be taken off.`
        : `${only.driver} will be taken off this order.`,
    );
  }

  const legs = legsArchived(status).filter((leg) => moving.some((t) => t.proofLegs?.includes(leg)));
  if (many) {
    for (const leg of legs) {
      const n = moving.filter((t) => t.proofLegs?.includes(leg)).length;
      out.push(`${n} ${n === 1 ? 'has' : 'have'} a ${LEG_LABEL[leg]} proof, which will be kept in history.`);
    }
  } else if (legs.length > 0) {
    const names = legs.map((leg) => LEG_LABEL[leg]).join(' and ');
    out.push(`The ${names} ${legs.length === 1 ? 'proof' : 'proofs'} will be kept in history.`);
  }

  const invoiced = moving.filter((t) => t.invoiceNumber).length;
  if (invoiced > 0) {
    out.push(
      many
        ? `${invoiced} ${invoiced === 1 ? 'is' : 'are'} on an invoice, which will not change.`
        : `On invoice ${only.invoiceNumber}: the invoice will not change.`,
    );
  }
  return out;
}

/** The proof taken last comes first, and of two taken at the same moment the one archived last. */
const takenLastFirst = (a: EarlierProofDto, b: EarlierProofDto) =>
  Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || Date.parse(b.supersededAt) - Date.parse(a.supersededAt);

/**
 * For each stop the new status counts as done and that has no proof now, the one the
 * server would bring back: the last one taken. One that never counted is brought back
 * only for the driver who took it, so `driverId` is who the order will end up with.
 */
function earlierProofsFor(
  status: TaskStatus | null,
  driverId: string,
  pod: { proof: PodLegDto[]; earlier?: EarlierProofDto[] } | undefined,
): EarlierProofDto[] {
  return legsDone(status)
    .filter((leg) => !pod?.proof.some((p) => p.leg === leg))
    .flatMap((leg) =>
      (pod?.earlier ?? [])
        .filter((p) => p.leg === leg && (!p.neverCounted || p.capturedByDriver?.id === driverId))
        .sort(takenLastFirst)
        .slice(0, 1),
    );
}

function earlierProofLabel(proofs: EarlierProofDto[], status: TaskStatus | null): string {
  const time = (at: string) => (businessDate(at) === businessTodayISO() ? businessClock(at) : formatOpsTime(at));
  const signed = (p: EarlierProofDto) =>
    p.signedByName ? `signed by ${p.signedByName}, ${time(p.capturedAt)}` : `taken ${time(p.capturedAt)}`;

  const [only, second] = proofs;
  // The stop is named only when it could be mistaken for the other one.
  const ownLeg: Leg = status === 'DELIVERED' ? 'DELIVERY' : 'PICKUP';
  if (only && !second && only.leg === ownLeg) return `Use the earlier proof (${signed(only)})`;
  const list = proofs.map((p) => `${LEG_LABEL[p.leg]} ${signed(p)}`).join('; ');
  return `Use the earlier ${proofs.length === 1 ? 'proof' : 'proofs'} (${list})`;
}

/**
 * Drivers who can take work now. The server refuses anyone else, except the
 * driver an order already has, who may keep it after clocking off.
 */
function driverOptions(roster: DriverDto[], own: Task | null) {
  const options = roster
    .filter((d) => d.active && d.onShift && d.id !== own?.driverId)
    .map((d) => ({ value: d.id, label: d.code ? `${d.name} (${d.code})` : d.name }));
  if (!own?.driverId) return options;

  const row = roster.find((d) => d.id === own.driverId);
  const offShift = row && !(row.active && row.onShift);
  return [
    { value: own.driverId, label: `${own.driver} (current driver${offShift ? ', off shift' : ''})` },
    ...options,
  ];
}

function ChangeStatusWindow({ tasks, onClose, onDone, initial }: ChangeStatusModalProps) {
  const uid = useId();
  const { flash } = useToast();
  const overrideStatus = useOverrideStatus();

  // Putting an order on an invoice sends no signal, and the warning below is the only one there is.
  const qc = useQueryClient();
  useEffect(() => {
    void qc.invalidateQueries({ queryKey: CONSIGNMENTS_KEY, exact: true });
    void qc.invalidateQueries({ queryKey: BOARD_LIST_KEY });
    void qc.invalidateQueries({ queryKey: ['consignment'] });
  }, [qc]);

  const [opened] = useState(tasks);
  const many = opened.length > 1;
  /** The orders still to change: all of them, then only the ones a run left unchanged. */
  const [ids, setIds] = useState(() => [...new Set(tasks.map((t) => t.id))]);

  const [status, setStatus] = useState<TaskStatus | null>(initial?.status ?? null);
  const [reason, setReason] = useState(initial?.reason ?? '');
  /** Null until the operator picks someone, so a swap made elsewhere is followed, not undone. */
  const [pickedDriver, setPickedDriver] = useState<string | null>(null);
  const [oneForAll, setOneForAll] = useState(false);
  /** The proofs that were on offer when the box was ticked: a tick never carries over to others. */
  const [tickedProofs, setTickedProofs] = useState<string | null>(null);

  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The last run, when it left orders unchanged. */
  const [result, setResult] = useState<OverrideResultDto | null>(null);
  const busy = progress !== null;

  const orders = useMemo(() => {
    const latest = new Map([...opened, ...tasks].map((t) => [t.id, t]));
    // The server just said these have no driver, whatever the list still shows.
    const driverless = new Set(result?.failed.filter((f) => f.code === 'DRIVER_REQUIRED').map((f) => f.id));
    return ids.flatMap((id) => {
      const t = latest.get(id);
      if (!t) return [];
      return [driverless.has(id) ? { ...t, driverId: '', driver: '' } : t];
    });
  }, [ids, opened, tasks, result]);
  const single = many ? null : (orders[0] ?? null);

  /* ------------------------------------------------------------------ driver */

  const driversQuery = useQuery({
    queryKey: DRIVERS_KEY,
    queryFn: () => api.listDrivers({ includeInactive: 'true' }),
    staleTime: 60_000,
  });
  const drivers = useMemo(
    () => driverOptions(driversQuery.data?.data ?? [], single),
    [driversQuery.data, single],
  );

  const needs = status !== null && needsDriver(status);
  const withoutDriver = orders.filter((t) => !t.driverId).length;
  // Someone picked who has gone off shift since is no pick any more.
  const picked = pickedDriver === null || drivers.some((d) => d.value === pickedDriver) ? pickedDriver : '';
  const driverId = picked ?? single?.driverId ?? '';
  // For one order this is simply "another driver was picked".
  const forAll = needs && (single ? driverId !== single.driverId : oneForAll);
  const mustPick = needs && (!!single || oneForAll || withoutDriver > 0);

  let pickLabel = 'Driver';
  if (!single) {
    pickLabel = oneForAll
      ? 'Pick the driver for all of them'
      : `${orderCount(withoutDriver)} ${withoutDriver === 1 ? 'has no driver. Pick one for it' : 'have no driver. Pick one for them'}`;
  }

  /* ------------------------------------------------------- what will happen */

  const moving = orders.filter((t) => {
    if (!needs) return t.status !== status;
    return t.status !== status || (forAll ? driverId : t.driverId || driverId) !== t.driverId;
  });
  const already = orders.length - moving.length;
  const warnings = status ? warningsFor(moving, status, many) : [];

  const offersEarlier = legsDone(status).length > 0;
  const podQuery = useQuery({
    queryKey: ['pod', single?.id ?? ''],
    queryFn: () => api.getPod(single?.id ?? ''),
    enabled: offersEarlier && !!single,
  });
  const earlierProofs = earlierProofsFor(status, driverId, podQuery.data);
  const offeredProofs = earlierProofs.map((p) => p.id).join();
  const useEarlier = tickedProofs === offeredProofs;
  // Only for orders this run changes: the server skips the rest, proofs and all.
  const showEarlier =
    offersEarlier && moving.length > 0 && (many || podQuery.isError || earlierProofs.length > 0);

  // The POD report prints the reason in place of a missing proof, and it goes to
  // the customer, so whoever types it has to know.
  const bringsBackDelivery = showEarlier && useEarlier && earlierProofs.some((p) => p.leg === 'DELIVERY');
  const reasonIsPrinted =
    status === 'DELIVERED' &&
    !bringsBackDelivery &&
    moving.some((t) => t.proofLegs && !t.proofLegs.includes('DELIVERY'));

  let missing: string | null = null;
  if (!status) missing = 'Pick a status.';
  else if (mustPick && !driverId) missing = 'Pick a driver.';
  else if (moving.length === 0) {
    missing = single
      ? `This order is already ${statusLabel(status)}.${needs ? ' Pick another status or another driver.' : ''}`
      : `All ${orders.length} are already ${statusLabel(status)}.`;
  } else if (reason.trim().length < OPS_REASON_MIN) {
    missing = `Give a reason, at least ${OPS_REASON_MIN} characters.`;
  }

  const driverOnly = !!single && single.status === status;
  let action = 'Change status';
  if (driverOnly && moving.length > 0) action = 'Change driver';
  else if (status) {
    action = many
      ? `Change ${orderCount(moving.length || orders.length)} to ${statusLabel(status)}`
      : `Change to ${statusLabel(status)}`;
  }

  /* --------------------------------------------------------------------- run */

  const run = async () => {
    if (busy || missing || !status) return;
    setError(null);
    setProgress({ done: 0, total: ids.length });
    try {
      const res = await overrideStatus(
        {
          consignmentIds: ids,
          status,
          reason: reason.trim(),
          ...(needs && (forAll || withoutDriver > 0) ? { driverId } : {}),
          ...(forAll ? { driverForAll: true } : {}),
          ...(showEarlier && useEarlier ? { useEarlierProofs: true } : {}),
        },
        orders,
        (done, total) => setProgress({ done, total }),
      );
      onDone?.(res);
      if (res.failed.length > 0) {
        setResult(res);
        setIds(res.failed.map((f) => f.id));
        return;
      }
      flash(doneMessage(res, single, driverOnly));
      onClose();
    } catch (err) {
      setError(requestProblem(err));
    } finally {
      setProgress(null);
    }
  };

  // Closing half-way would hide which orders were refused.
  const requestClose = () => {
    if (!busy) onClose();
  };

  // The button that had the focus was disabled while sending, so a keyboard user
  // is taken to what went wrong instead of being left nowhere.
  const problemRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error || result) problemRef.current?.focus();
  }, [error, result]);

  const closedOff = orders.length > 0 && orders.every((t) => isClosedOff(t.status));
  // As the server counts it: a pickup dispatch marked by hand has a time and no proof.
  const pickupProved = orders.every((t) => t.proofLegs?.includes('PICKUP'));
  const collected = orders.every((t) => t.pickedUpAt != null || t.proofLegs?.includes('PICKUP'));

  return (
    <Modal
      open
      onClose={requestClose}
      title={
        single ? (
          <OrderTitle order={single}>Change status of {mainNumber(single)}</OrderTitle>
        ) : (
          `Change status of ${orderCount(orders.length)}`
        )
      }
      width={720}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div id={`${uid}-hint`} role="status" className="mr-auto min-w-0 text-xs text-muted-foreground">
            {progress ? <Progress {...progress} /> : missing}
          </div>
          <Button variant="utility" size="sm" className="max-md:h-9" disabled={busy} onClick={requestClose}>
            {result ? 'Close' : 'Cancel'}
          </Button>
          <Button
            variant="primary"
            size="sm"
            className="max-md:h-9"
            disabled={busy || missing !== null}
            aria-describedby={`${uid}-hint`}
            onClick={() => void run()}
          >
            {busy ? 'Changing…' : action}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {(error || result) && (
          <div
            ref={problemRef}
            role="alert"
            tabIndex={-1}
            className="flex flex-col gap-2 rounded-md bg-destructive/10 px-3 py-2.5 text-xs text-destructive outline-none"
          >
            {error && <p>{error}</p>}
            {result && <Failures result={result} opened={opened} many={many} />}
          </div>
        )}

        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-4">
          {closedOff && (
            <div className="flex flex-col gap-1.5 rounded-md bg-muted px-3 py-2.5">
              <Shortcut label="Restart pickup" onClick={() => setStatus('ASSIGNED')}>
                Back to Assigned, to be collected again.
              </Shortcut>
              {collected && (
                <Shortcut label="Restart delivery" onClick={() => setStatus('PICKED_UP')}>
                  Back to Picked Up.{pickupProved && ' The pickup proof stays.'}
                </Shortcut>
              )}
            </div>
          )}

          <fieldset className="min-w-0">
            <legend className="mb-1.5 text-xs font-medium">New status</legend>
            {/* Two columns read downwards, so the lifecycle order holds on every width. */}
            <div className="grid gap-1.5 sm:grid-flow-col sm:grid-cols-2 sm:grid-rows-[repeat(5,auto)]">
              {ALL_STATUSES.map((s) => (
                <label
                  key={s}
                  className={cn(
                    'flex cursor-pointer items-start gap-2.5 rounded-md border px-2.5 py-2 transition-colors',
                    'has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50',
                    status === s ? 'border-primary bg-accent' : 'border-border hover:bg-muted',
                    busy && 'cursor-not-allowed opacity-60',
                  )}
                >
                  <input
                    type="radio"
                    name={`${uid}-status`}
                    value={s}
                    checked={status === s}
                    onChange={() => setStatus(s)}
                    aria-labelledby={`${uid}-${s}`}
                    aria-describedby={`${uid}-${s}-about`}
                    className="mt-1 size-3.5 shrink-0 accent-primary outline-none"
                  />
                  <span className="flex min-w-0 flex-col items-start gap-1">
                    <span id={`${uid}-${s}`}>
                      <StatusChip status={s} />
                    </span>
                    <span id={`${uid}-${s}-about`} className="text-xs text-muted-foreground">
                      {single?.status === s && <strong className="font-semibold text-foreground">Current status. </strong>}
                      {STATUS_META[s].description}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          {needs && (
            <div className="flex flex-col gap-2">
              {many && withoutDriver < orders.length && (
                <fieldset className="flex min-w-0 flex-col gap-1.5">
                  <legend className="mb-1.5 text-xs font-medium">Driver</legend>
                  {[false, true].map((all) => (
                    <label key={String(all)} className="flex items-start gap-2 text-sm">
                      <input
                        type="radio"
                        name={`${uid}-driver-mode`}
                        checked={oneForAll === all}
                        onChange={() => {
                          setOneForAll(all);
                          // Someone picked for the few without a driver was not picked for everyone.
                          setPickedDriver(null);
                        }}
                        className="mt-1 size-3.5 shrink-0 accent-primary"
                      />
                      {all ? `One driver for all ${orders.length}` : 'Each order keeps its own driver'}
                    </label>
                  ))}
                </fieldset>
              )}
              {mustPick && (
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${uid}-driver`} className="text-xs font-medium">
                    {pickLabel}
                  </label>
                  <Select
                    id={`${uid}-driver`}
                    value={driverId}
                    placeholder={
                      driversQuery.isPending
                        ? 'Loading drivers…'
                        : drivers.length === 0 && !driversQuery.isError
                          ? 'No driver is on shift'
                          : 'Pick a driver'
                    }
                    options={drivers}
                    onChange={(e) => setPickedDriver(e.target.value)}
                  />
                  {driversQuery.isError && (
                    <p role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
                      The driver list could not be loaded.
                      <Button size="sm" onClick={() => void driversQuery.refetch()}>
                        Try again
                      </Button>
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {status && (warnings.length > 0 || (already > 0 && moving.length > 0)) && (
            <ul
              aria-label="Before you confirm"
              className="flex flex-col gap-1 rounded-md bg-warning/5 px-3 py-2.5 text-xs text-warning"
            >
              {already > 0 && moving.length > 0 && (
                <li>{`${already} ${already === 1 ? 'is' : 'are'} already ${statusLabel(status)} and will be skipped.`}</li>
              )}
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          {offersEarlier && single && podQuery.isLoading && (
            <p className="text-xs text-muted-foreground">Looking for an earlier proof…</p>
          )}
          {showEarlier && (
            <Checkbox
              checked={useEarlier}
              disabled={busy}
              onChange={(e) => setTickedProofs(e.target.checked ? offeredProofs : null)}
              label={
                many
                  ? 'Use earlier proofs where there are any'
                  : earlierProofs.length > 0
                    ? earlierProofLabel(earlierProofs, status)
                    : 'Use the earlier proof, if there is one'
              }
            />
          )}

          <div className="flex flex-col gap-1">
            <label htmlFor={`${uid}-reason`} className="text-xs font-medium">
              Reason
            </label>
            <Textarea
              id={`${uid}-reason`}
              rows={2}
              value={reason}
              maxLength={OPS_REASON_MAX}
              required
              placeholder="e.g. Receiver confirmed by phone, driver's battery died"
              aria-describedby={`${uid}-reason-about`}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void run();
                }
              }}
            />
            <div id={`${uid}-reason-about`} className="text-[11px] text-muted-foreground">
              <p>Saved in the history of {many ? 'each order' : 'the order'}.</p>
              {reasonIsPrinted && (
                <p className="text-warning">
                  Without a delivery proof, the reason is printed on the customer&apos;s POD report.
                </p>
              )}
            </div>
          </div>
        </fieldset>
      </div>
    </Modal>
  );
}

/** What the toast says once every order went through. */
function doneMessage(res: OverrideResultDto, single: Task | null, driverOnly: boolean): string {
  const label = statusLabel(res.status);
  const { updated, skipped } = res.counts;
  if (single) {
    const name = mainNumber(single);
    if (updated === 0) return `${name} was already ${label}`;
    return driverOnly ? `Driver changed on ${name}` : `${name} changed to ${label}`;
  }
  const was = skipped > 0 ? `, ${skipped} already ${skipped === 1 ? 'was' : 'were'}` : '';
  return `${orderCount(updated)} changed to ${label}${was}`;
}

function Progress({ done, total }: { done: number; total: number }) {
  // One order has no "half-way"; the button already says it is working.
  if (total === 1) return null;
  return (
    <span className="flex items-center gap-2">
      <span
        role="progressbar"
        aria-label="Orders changed"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="block h-1.5 w-24 overflow-hidden rounded-full bg-muted"
      >
        <span
          className="block h-full rounded-full bg-chart-created transition-[width]"
          style={{ width: `${Math.round((done / total) * 100)}%` }}
        />
      </span>
      <span className="tabular-nums">{`${done} of ${total} done`}</span>
    </span>
  );
}

function Failures({ result, opened, many }: { result: OverrideResultDto; opened: Task[]; many: boolean }) {
  const { failed, counts, status } = result;
  if (!many) return <p>{`This order was not changed: ${failed[0]?.message ?? ''}`}</p>;

  const byId = new Map(opened.map((t) => [t.id, t]));
  const was = counts.skipped > 0 ? `, ${counts.skipped} already ${counts.skipped === 1 ? 'was' : 'were'}` : '';
  return (
    <>
      <p className="font-medium">
        {`${orderCount(counts.updated)} changed to ${statusLabel(status)}${was}. Not changed: ${counts.failed}.`}
      </p>
      {/* Focusable, because a list of 200 has to scroll from the keyboard too. */}
      <ul aria-label="Orders not changed" tabIndex={0} className="flex max-h-48 flex-col gap-1 overflow-y-auto">
        {failed.map((f) => (
          <li key={f.id}>
            <span className="font-semibold">{mainNumber(byId.get(f.id) ?? f) || 'Order'}</span>: {f.message}
          </li>
        ))}
      </ul>
    </>
  );
}

/** A named starting point: it only fills in the status, the operator still confirms. */
function Shortcut({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
      <Button size="sm" onClick={onClick}>
        {label}
      </Button>
      <span className="text-xs text-muted-foreground">{children}</span>
    </div>
  );
}
