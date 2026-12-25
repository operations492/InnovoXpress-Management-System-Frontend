/**
 * The red "cancelled by customer" banner shown above every tab of the order
 * view while a cancellation stands (not reinstated, not retracted).
 *
 * Recording a cancellation sets the order to Cancelled, and Reinstate withdraws
 * it and reopens the order. What the operator still has to do depends on where
 * the job physically is. Cancelled does not say that, so for a cancelled order
 * it is read from the status the note was written at. An order can also stand
 * under a cancellation without being Cancelled (a note from before cancelling
 * changed the status, or an order marked Failed since); then the current status
 * decides. The server refuses any assignment while it stands.
 */
import { useId, useState } from 'react';
import { Button, Textarea } from '@/ui';
import { useOpsLog, useOpsLogActions } from './useOpsLog';
import {
  OPS_REASON_MAX,
  OPS_REASON_MIN,
  channelLabel,
  errorText,
  formatOpsTime,
  opsStatusLabel,
  reinstateEffect,
} from './opsLogFormat';

export interface OpsLogBannerProps {
  consignmentId: string;
  /** The order's current status. */
  status: string;
  driverName: string | null;
  /** Detach the driver (ASSIGNED only). Omit to hide the button. */
  onUnassign?: () => Promise<unknown> | void;
}

const STARTED = new Set(['EN_ROUTE_TO_PICKUP', 'AT_PICKUP']);
const COLLECTED = new Set(['PICKED_UP', 'EN_ROUTE_TO_DELIVERY', 'AT_DELIVERY']);

export function OpsLogBanner({ consignmentId, status, driverName, onUnassign }: OpsLogBannerProps) {
  const uid = useId();
  const { data } = useOpsLog(consignmentId);
  const { withdraw } = useOpsLogActions(consignmentId);

  const [unassigning, setUnassigning] = useState(false);
  const [unassignError, setUnassignError] = useState<string | null>(null);
  const [reinstateOpen, setReinstateOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [reinstating, setReinstating] = useState(false);
  const [reinstateError, setReinstateError] = useState<string | null>(null);

  const cancellation = data?.summary.cancellation ?? null;
  if (!cancellation) return null;

  const trimmed = reason.trim();
  const reasonValid = trimmed.length >= OPS_REASON_MIN && trimmed.length <= OPS_REASON_MAX;
  const driver = driverName?.trim() || 'the driver';

  const handleUnassign = async () => {
    if (!onUnassign || unassigning) return;
    setUnassigning(true);
    setUnassignError(null);
    try {
      await onUnassign();
    } catch (err) {
      setUnassignError(errorText(err, 'Could not unassign the driver.'));
    } finally {
      setUnassigning(false);
    }
  };

  const handleReinstate = async () => {
    if (!reasonValid || reinstating) return;
    setReinstating(true);
    setReinstateError(null);
    try {
      await withdraw.mutateAsync({ noteId: cancellation.id, text: trimmed });
      setReason('');
      setReinstateOpen(false);
    } catch (err) {
      setReinstateError(errorText(err, 'Could not reinstate the order.'));
    } finally {
      setReinstating(false);
    }
  };

  const channel = channelLabel(cancellation.contactChannel);
  const isCancelled = status === 'CANCELLED';
  const jobStage = isCancelled ? cancellation.statusAtWrite : status;

  return (
    <section
      aria-label="Cancelled by customer"
      className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2.5 text-[12.5px] text-foreground"
    >
      <p className="font-semibold uppercase tracking-wide text-danger">
        Cancelled by customer · {formatOpsTime(cancellation.at)} · {cancellation.byName} · while{' '}
        {opsStatusLabel(cancellation.statusAtWrite)}
      </p>
      <p className="mt-1 whitespace-pre-wrap break-words">
        <span className="text-muted-foreground">Requested by </span>
        <span className="font-medium">{cancellation.contactName}</span>
        {channel && <span className="text-muted-foreground"> ({channel})</span>}
        <span className="text-muted-foreground">: </span>
        {cancellation.body}
      </p>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        {status === 'ASSIGNED' && (
          <>
            <span className="text-xs">
              {driverName ? `${driverName} is still assigned.` : 'A driver is still assigned.'}
            </span>
            {onUnassign && (
              <Button
                type="button"
                size="sm"
                variant="danger"
                disabled={unassigning}
                onClick={() => void handleUnassign()}
              >
                {unassigning ? 'Unassigning…' : 'Unassign driver'}
              </Button>
            )}
          </>
        )}
        {status === 'UNASSIGNED' && (
          <span className="text-xs">No driver can be assigned while this stands.</span>
        )}
        {isCancelled && (
          <span className="flex-1 basis-60 text-xs">
            Recording this set the order to Cancelled and closed it to the driver. No driver can be assigned until it
            is reinstated.
          </span>
        )}
        {status === 'FAILED' && (
          <span className="flex-1 basis-60 text-xs">
            The order is marked Failed. Use Change status to restart it.
          </span>
        )}
        {STARTED.has(jobStage) && (
          <span className="text-xs font-medium">
            {isCancelled
              ? `The job had already started — call ${driver}.`
              : `The job has already started — call ${driver}, then set it to Cancelled with Change status.`}
          </span>
        )}
        {COLLECTED.has(jobStage) && (
          <span className="text-xs font-medium">Goods already collected — treat as a return to sender.</span>
        )}

        {!reinstateOpen && (
          <Button
            type="button"
            size="sm"
            variant="utility"
            className="ml-auto"
            aria-expanded={false}
            aria-controls={`${uid}-reinstate`}
            onClick={() => {
              setReinstateOpen(true);
              setReinstateError(null);
            }}
          >
            Reinstate…
          </Button>
        )}
      </div>

      {unassignError && (
        <p role="alert" className="mt-2 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {unassignError}
        </p>
      )}

      {reinstateOpen && (
        <form
          id={`${uid}-reinstate`}
          aria-label="Reinstate the order"
          className="mt-2 flex flex-col gap-1.5 border-t border-danger/20 pt-2"
          onSubmit={(e) => {
            e.preventDefault();
            void handleReinstate();
          }}
        >
          <label htmlFor={`${uid}-reason`} className="text-[11.5px] font-medium">
            Why is the order going ahead after all?
          </label>
          <Textarea
            id={`${uid}-reason`}
            rows={2}
            autoFocus
            value={reason}
            maxLength={OPS_REASON_MAX}
            placeholder="e.g. Customer called back — ship as booked"
            aria-describedby={`${uid}-hint`}
            disabled={reinstating}
            onChange={(e) => {
              setReason(e.target.value);
              if (reinstateError) setReinstateError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void handleReinstate();
              }
            }}
          />
          <p id={`${uid}-hint`} className="text-[11px] text-muted-foreground">
            The cancellation stays in the Ops Log; {reinstateEffect(status)}. At least {OPS_REASON_MIN} characters.
          </p>
          {reinstateError && (
            <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {reinstateError}
            </p>
          )}
          <div className="flex items-center justify-end gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={reinstating}
              onClick={() => {
                setReinstateOpen(false);
                setReason('');
                setReinstateError(null);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" size="sm" variant="primary" disabled={!reasonValid || reinstating}>
              {reinstating ? 'Reinstating…' : 'Reinstate order'}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}
