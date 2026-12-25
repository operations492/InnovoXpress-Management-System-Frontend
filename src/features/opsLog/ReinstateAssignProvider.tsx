/**
 * "Reinstate & assign" — the answer to a single assign refused with
 * CANCELLATION_ON_FILE.
 *
 * The server refuses to give a driver a cancelled order: one whose status is
 * Cancelled, or one with a cancellation still standing in its Ops Log. A plain
 * error toast would leave the operator hunting for the way out; this dialog
 * shows the server's own message, takes the reason the order goes ahead, reopens
 * it and gives it the driver — one decision, one click.
 *
 * Mounted in app/providers.tsx above TasksProvider and AlertsProvider, so every
 * page that assigns through useTaskActions gets it. Outside the provider (unit
 * tests that render a page bare) the hook is a no-op rather than a throw.
 */
import { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Button, Modal, Textarea } from '@/ui';
import { ApiError, api } from '@/lib/api';
import type { ConsignmentDto } from '@/lib/api';
import { useToast } from '@/components/Toast';
import { statusLabel } from '@/domain/status';
import type { TaskStatus } from '@/domain/status';
import { refreshOrders } from '@/store/refreshOrders';

/** The server's error code for an assign refused because the order is cancelled. */
export const CANCELLATION_ON_FILE = 'CANCELLATION_ON_FILE';

const MIN_REASON = 3;
const MAX_REASON = 500;

export interface ReinstateAssignArgs {
  consignmentId: string;
  driverId: string;
  /** The server's refusal, shown as-is ("Cancelled by customer 15:02 (Sara K) …"). */
  message: string;
}

export interface ReinstateAssignApi {
  prompt: (args: ReinstateAssignArgs) => void;
}

const NOOP: ReinstateAssignApi = { prompt: () => undefined };

const ReinstateAssignContext = createContext<ReinstateAssignApi>(NOOP);

export function useReinstateAssign(): ReinstateAssignApi {
  return useContext(ReinstateAssignContext);
}

/**
 * Reopens a Cancelled order with its driver, in one move: withdrawing first and
 * assigning second would leave it reopened with no driver if the assign failed,
 * and a collected order cannot be assigned at all. The server withdraws any
 * standing cancellation with it. Goods already collected are not collected again.
 */
async function reopenWithDriver(order: ConsignmentDto, driverId: string, reason: string): Promise<TaskStatus> {
  const collected = order.pickedUpAt != null || (order.proofs ?? []).some((p) => p.leg === 'PICKUP');
  const status: TaskStatus = collected ? 'PICKED_UP' : 'ASSIGNED';
  const result = await api.overrideStatus({
    consignmentIds: [order.id],
    status,
    reason,
    driverId,
    driverForAll: true,
  });
  // One order, but still a 200 with a list: a refusal is in `failed`.
  const refused = result.failed[0];
  if (refused) throw new Error(refused.message);
  return status;
}

function messageOf(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return 'Something went wrong';
}

export function ReinstateAssignProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const { flash } = useToast();
  const [pending, setPending] = useState<ReinstateAssignArgs | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const prompt = useCallback((args: ReinstateAssignArgs) => {
    setPending(args);
    setReason('');
    setError(null);
    setBusy(false);
  }, []);

  const value = useMemo<ReinstateAssignApi>(() => ({ prompt }), [prompt]);

  const close = () => {
    if (busy) return;
    setPending(null);
    setReason('');
    setError(null);
  };

  const trimmed = reason.trim();
  const canSubmit = !!pending && !busy && trimmed.length >= MIN_REASON;

  const submit = async () => {
    if (!pending || busy || trimmed.length < MIN_REASON) return;
    const { consignmentId, driverId } = pending;
    setBusy(true);
    setError(null);
    let withdrew = false;
    try {
      // Read fresh: the refusal says neither which kind of cancelled this is nor
      // whether the goods were collected, and someone may have reinstated it since.
      const order = await api.getConsignment(consignmentId);
      if (order.status === 'CANCELLED') {
        const status = await reopenWithDriver(order, driverId, trimmed);
        setPending(null);
        setReason('');
        flash(`Order reinstated as ${statusLabel(status)} — driver assigned`);
        return;
      }
      // Look the standing cancellation up fresh: the id is not in the refusal,
      // and someone may have reinstated it since. None standing → just retry.
      const log = await api.listOpsNotes(consignmentId);
      const standing = log.summary.cancellation;
      if (standing) {
        await api.withdrawOpsNote(consignmentId, standing.id, trimmed);
        withdrew = true;
      }
      // The same call the tasks store makes for a single order.
      await api.assignDriver(consignmentId, driverId);
      setPending(null);
      setReason('');
      flash(withdrew ? 'Cancellation withdrawn — driver assigned' : 'Driver assigned');
    } catch (e) {
      const code = e instanceof ApiError ? e.code : null;
      const text = messageOf(e);
      setError(
        withdrew && code !== CANCELLATION_ON_FILE
          ? `The cancellation was withdrawn, but the assign failed: ${text}`
          : text,
      );
    } finally {
      setBusy(false);
      // Settle either way: a withdraw may have landed even if the assign did not.
      refreshOrders(qc);
    }
  };

  return (
    <ReinstateAssignContext.Provider value={value}>
      {children}
      <Modal
        open={pending !== null}
        onClose={close}
        title="This order is cancelled"
        width={480}
        footer={
          <>
            <Button variant="utility" size="sm" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={() => void submit()} disabled={!canSubmit}>
              {busy ? 'Working…' : 'Reinstate & assign'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-[13.5px] leading-relaxed text-body">
          <div className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-[12.5px] text-danger">
            {pending?.message}
          </div>
          <p className="text-[12.5px] text-muted-foreground">
            Reinstating reopens the order and gives it to the driver, signed with your name and the
            reason below. If the goods were already collected it goes back to Picked Up. A
            cancellation in the Ops Log is withdrawn.
          </p>
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-muted-foreground">Why is the order going ahead?</span>
            <Textarea
              autoFocus
              rows={3}
              maxLength={MAX_REASON}
              value={reason}
              disabled={busy}
              placeholder="e.g. Customer called back — delivery still wanted"
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  void submit();
                }
              }}
            />
            <span className="text-[11.5px] text-muted-foreground">
              At least {MIN_REASON} characters · {MAX_REASON - reason.length} left
            </span>
          </label>
          {error && (
            <div
              role="alert"
              className="rounded-lg border border-danger/30 bg-danger/5 px-3 py-2 text-[12.5px] text-danger"
            >
              {error}
            </div>
          )}
        </div>
      </Modal>
    </ReinstateAssignContext.Provider>
  );
}
